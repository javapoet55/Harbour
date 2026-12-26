import { activeWhere, countDevices, daily, deviceCategory, voiceSeconds } from './admin-rollup';
import { dateFormatter } from '@/lib/date-formatter';
import { Prisma } from '@/generated/prisma';
import { reportedDevice } from './account-device';
import { prisma } from '@/server/db';
import { normalizeVoiceSeconds } from '@/server/voice/usage';

export type AdminPlan = 'FREE' | 'PRO' | 'MAX';
export type TrendPoint = { label: string; value: number };

const monthlyPrices: Record<AdminPlan, number> = { FREE: 0, PRO: 9.99, MAX: 19.99 };

export function normalizeAdminPlan(value: string | null | undefined): AdminPlan {
  const plan = value?.trim().toUpperCase();
  return plan === 'PRO' || plan === 'MAX' ? plan : 'FREE';
}

export function estimateMonthlyRevenue(plans: AdminPlan[]) {
  return plans.reduce((total, plan) => total + monthlyPrices[plan], 0);
}

function startOfDay(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function dayKey(date: Date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function dayLabel(date: Date) {
  return dateFormatter('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(date);
}

function growth(current: number, previous: number) {
  if (!previous) return current ? 100 : 0;
  return Math.round(((current - previous) / previous) * 100);
}

export const overviewViews = [
  'overview',
  'metrics',
  'directory',
  'voiceHistory',
  'users',
  'active',
  'signups',
  'actions',
  'voice',
  'recentVoice',
] as const;
export type OverviewView = (typeof overviewViews)[number];

export async function getAdminSnapshot(days = 30, range?: { from: Date; to: Date }, view?: OverviewView, page = 0) {
  const generatedAt = new Date();
  const now = range ? new Date(range.to) : new Date();
  if (range) now.setUTCHours(23, 59, 59, 999);
  const since = range ? startOfDay(range.from) : startOfDay(now);
  if (!range) since.setUTCDate(since.getUTCDate() - days + 1);
  if (range) days = Math.max(1, Math.round((+startOfDay(range.to) - +since) / 86_400_000) + 1);
  const until = new Date(now.getTime() + 1);
  const previousSince = new Date(since);
  previousSince.setUTCDate(previousSince.getUTCDate() - days);

  const createdAt = { gte: since, lt: until };
  const active = activeWhere(since, until);
  const skip = page * 25;
  const userView = !view || ['overview', 'users', 'signups', 'active', 'directory'].includes(view);
  const pagedUsers = view && view !== 'directory';
  const pagedVoice = view && view !== 'voiceHistory';
  const preview = view === 'overview';
  const voiceView = !pagedVoice || preview || view === 'voice' || view === 'recentVoice';
  const user = { select: { email: true, deletedAt: true } };
  const [
    totalUsers,
    verifiedUsers,
    activeUsers,
    base,
    plans,
    deviceCounts,
    registrations,
    actions,
    usage,
    tasks,
    shoppingLists,
    moments,
    sessions,
    users,
    actionRows,
  ] = await Promise.all([
    prisma.user.count({ where: { deletedAt: null } }),
    prisma.user.count({ where: { deletedAt: null, emailVerifiedAt: { not: null } } }),
    prisma.user.count({ where: { deletedAt: null, ...active } }),
    prisma.user.count({ where: { deletedAt: null, createdAt: { lt: since } } }),
    prisma.userMemory.groupBy({
      by: ['value'],
      where: { key: 'billing:plan', user: { deletedAt: null } },
      _count: { _all: true },
    }),
    countDevices(generatedAt),
    daily('users', previousSince, until),
    daily('actions', previousSince, until),
    daily('voice', previousSince, until),
    prisma.task.count({ where: { deletedAt: null, createdAt } }),
    prisma.shoppingList.count({ where: { createdAt } }),
    prisma.importantMoment.count({ where: { createdAt } }),
    prisma.voiceSession.count({ where: { createdAt } }),
    userView
      ? prisma.user.findMany({
          where: {
            deletedAt: null,
            ...(preview || view === 'signups' ? { createdAt } : view === 'active' ? active : {}),
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take: preview ? 6 : pagedUsers ? 25 : undefined,
          select: {
            id: true,
            email: true,
            name: true,
            timeZone: true,
            createdAt: true,
            updatedAt: true,
            emailVerifiedAt: true,
            memories: {
              where: {
                key: {
                  in: [
                    'billing:plan',
                    'profile:city',
                    'profile:country',
                    'device:platform',
                    'device:model',
                    'device:login',
                  ],
                },
              },
              select: { key: true, value: true },
            },
            pushSubscriptions: { orderBy: { updatedAt: 'desc' }, take: 1, select: { userAgent: true } },
            feedback: {
              where: { bugReport: { expiresAt: { gt: generatedAt } } },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
              take: 1,
              select: { bugReport: { select: { metadata: true } } },
            },
          },
        })
      : [],
    !view || view === 'actions'
      ? prisma.assistantAction.findMany({
          where: { createdAt },
          select: { id: true, user, intent: true, executed: true, createdAt: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip,
          take: view ? 25 : undefined,
        })
      : [],
  ]);

  // Aggregate per account in SQL. Nested relation limits can still materialize entire histories in Prisma.
  const scope =
    pagedUsers && users.length ? Prisma.sql`AND "userId" IN (${Prisma.join(users.map((u) => u.id))})` : Prisma.empty;
  const userUsage = users.length
    ? await prisma.$queryRaw<Array<{ userId: string; seconds: bigint; actions: bigint; last: Date | bigint }>>`
    WITH activity AS (
      SELECT "userId", MAX("updatedAt") AS stamp,
        SUM(CASE WHEN "updatedAt" >= ${since} THEN ${voiceSeconds()} ELSE 0 END) AS seconds, 0 AS actions
        FROM "UserMemory" WHERE kind='voice_usage' AND "updatedAt" >= ${previousSince}
        AND "updatedAt" < ${until} ${scope} GROUP BY "userId"
      UNION ALL
      SELECT "userId", MAX("createdAt"), 0, SUM(CASE WHEN "createdAt" >= ${since} THEN 1 ELSE 0 END)
        FROM "AssistantAction" WHERE "createdAt" >= ${previousSince} AND "createdAt" < ${until} ${scope} GROUP BY "userId"
      UNION ALL
      SELECT "userId", MAX("createdAt"), 0, 0 FROM "ActivityLog"
        WHERE "createdAt" >= ${previousSince} AND "createdAt" < ${until} ${scope} GROUP BY "userId"
      UNION ALL
      SELECT "userId", MAX("createdAt"), 0, 0 FROM "VoiceSession"
        WHERE "createdAt" >= ${previousSince} AND "createdAt" < ${until} ${scope} GROUP BY "userId"
    ) SELECT "userId", MAX(stamp) AS last, CAST(SUM(seconds) AS BIGINT) AS seconds,
      CAST(SUM(actions) AS BIGINT) AS actions FROM activity GROUP BY "userId"`
    : [];
  const byUser = new Map(userUsage.map((row) => [row.userId, row]));
  const adminUsers = users.map((u) => {
    const saved = new Map(u.memories.map((m) => [m.key, m.value.trim().slice(0, 100)]));
    const plan = normalizeAdminPlan(saved.get('billing:plan'));
    const model = saved.get('device:model'),
      platform = saved.get('device:platform');
    const report = reportedDevice(u.feedback[0]?.bugReport?.metadata);
    const category = deviceCategory(
      model,
      platform,
      report,
      saved.get('device:login') || u.pushSubscriptions[0]?.userAgent,
    );
    const activity = byUser.get(u.id);
    const dates = [u.updatedAt];
    if (activity) dates.push(new Date(Number(activity.last)));
    return {
      id: u.id,
      name: u.name,
      email: u.email,
      timeZone: u.timeZone,
      plan,
      verified: !!u.emailVerifiedAt,
      city: saved.get('profile:city') || null,
      country: saved.get('profile:country') || null,
      device: model || report || category || platform || null,
      createdAt: u.createdAt.toISOString(),
      activeInPeriod: dates.some((d) => d >= since && d < until),
      lastActiveAt: new Date(Math.max(...dates.map(Number))).toISOString(),
      aiActions: Number(activity?.actions ?? 0),
      voiceMinutes: Math.round(Number(activity?.seconds ?? 0) / 6) / 10,
      estimatedMonthlyRevenue: monthlyPrices[plan],
    };
  });

  // Offset the merged stream in SQL so even late pages read only 25 detail records.
  const window =
    voiceView && pagedVoice
      ? await prisma.$queryRaw<Array<{ id: string; kind: string }>>`
    SELECT id, kind FROM (
      SELECT id, 'usage' AS kind, "updatedAt" AS stamp FROM "UserMemory"
      WHERE kind='voice_usage' AND "updatedAt" >= ${since} AND "updatedAt" < ${until}
      ${
        view === 'voice'
          ? Prisma.empty
          : Prisma.sql`UNION ALL SELECT id, 'session', "createdAt" FROM "VoiceSession"
        WHERE "createdAt" >= ${since} AND "createdAt" < ${until}`
      }
    ) v ORDER BY stamp DESC, kind DESC, id DESC LIMIT ${preview ? 8 : 25} OFFSET ${skip}`
      : [];
  const ids = (kind: string) =>
    pagedVoice ? { id: { in: window.filter((row) => row.kind === kind).map((row) => row.id) } } : {};
  const [currentVoiceRows, voiceSessions] = voiceView
    ? await Promise.all([
        prisma.userMemory.findMany({
          where: { kind: 'voice_usage', updatedAt: createdAt, ...ids('usage') },
          select: { id: true, user, value: true, source: true, updatedAt: true },
          orderBy: { id: 'desc' },
        }),
        prisma.voiceSession.findMany({
          where: { createdAt, ...ids('session') },
          select: { id: true, user, status: true, createdAt: true, _count: { select: { transcripts: true } } },
          orderBy: { id: 'desc' },
        }),
      ])
    : [[], []];
  const email = (record: { user: { email: string; deletedAt: Date | null } }) =>
    record.user.deletedAt ? 'Unknown user' : record.user.email;
  const first = dayKey(since);
  function totals(rows: typeof usage, field: 'n' | 'seconds' = 'n') {
    let current = 0,
      previous = 0;
    for (const row of rows) {
      if (row.day < first) previous += Number(row[field]);
      else current += Number(row[field]);
    }
    return { current, previous };
  }
  const signups = totals(registrations),
    ai = totals(actions),
    duration = totals(usage, 'seconds');
  const voiceCount = totals(usage).current;
  const planCounts = { FREE: totalUsers, PRO: 0, MAX: 0 };
  for (const row of plans) {
    const plan = normalizeAdminPlan(row.value);
    planCounts[plan] += row._count._all;
    planCounts.FREE -= row._count._all;
  }
  const estimatedMrr = monthlyPrices.PRO * planCounts.PRO + monthlyPrices.MAX * planCounts.MAX;
  function trend(rows: typeof usage, minutes = false): TrendPoint[] {
    const values = new Map(
      rows.map((row) => [row.day, minutes ? Math.round(Number(row.seconds) / 6) / 10 : Number(row.n)]),
    );
    return Array.from({ length: days }, (_, i) => {
      const date = new Date(+since + i * 86400000);
      return { label: dayLabel(date), value: values.get(dayKey(date)) ?? 0 };
    });
  }
  const signupTrend = trend(registrations);
  let running = base;
  const detailCount = {
    users: totalUsers,
    signups: signups.current,
    active: activeUsers,
    actions: ai.current,
    voice: voiceCount,
    recentVoice: voiceCount + sessions,
    overview: 0,
    directory: totalUsers,
    metrics: 0,
    voiceHistory: voiceCount + sessions,
  };
  const featureCounts = [
    { label: 'Tasks & planning', value: tasks, color: '#1d7dfa' },
    { label: 'AI assistant', value: ai.current, color: '#7655eb' },
    { label: 'Voice sessions', value: sessions + voiceCount, color: '#17b8b0' },
    { label: 'Shopping lists', value: shoppingLists, color: '#ee5b9a' },
    { label: 'Important moments', value: moments, color: '#f0a13b' },
  ].sort((a, b) => b.value - a.value);

  const voiceRecords = [
    ...currentVoiceRows.map((row) => ({
      id: `usage-${row.id}`,
      user: email(row),
      date: row.updatedAt.toISOString(),
      minutes: normalizeVoiceSeconds(row.value) / 60,
      type: row.source === 'ios-realtime' ? 'Realtime' : 'Voice',
      status: 'Completed',
    })),
    ...voiceSessions.map((row) => ({
      id: row.id,
      user: email(row),
      date: row.createdAt.toISOString(),
      minutes: null,
      type: row._count.transcripts ? 'Transcription' : 'Voice',
      status: row.status,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));

  return {
    generatedAt: generatedAt.toISOString(),
    rangeStart: since.toISOString(),
    rangeEnd: new Date(until.getTime() - 1).toISOString(),
    days,
    metrics: {
      totalUsers,
      newUsers: signups.current,
      activeUsers,
      aiActions: ai.current,
      voiceMinutes: Math.round(duration.current / 6) / 10,
      voiceSessions: sessions + voiceCount,
      estimatedMrr: Math.round(estimatedMrr * 100) / 100,
      verifiedUsers,
    },
    changes: {
      newUsers: growth(signups.current, signups.previous),
      aiActions: growth(ai.current, ai.previous),
      voiceMinutes: growth(duration.current, duration.previous),
    },
    planCounts,
    deviceCounts,
    users: adminUsers,
    featureCounts,
    ...(view ? { detailCount: detailCount[view] } : {}),
    trends: {
      signups: signupTrend,
      totalUsers: signupTrend.map(({ label, value }) => ({ label, value: (running += value) })),
      aiActions: trend(actions),
      voiceMinutes: trend(usage, true),
    },
    actionRecords: actionRows.map((row) => ({
      id: row.id,
      user: email(row),
      intent: row.intent,
      executed: row.executed,
      date: row.createdAt.toISOString(),
    })),
    voiceRecords,
    recentVoice: voiceRecords
      .slice(0, 8)
      .map((row) => ({ ...row, minutes: row.minutes === null ? null : Math.round(row.minutes * 10) / 10 })),
  };
}
