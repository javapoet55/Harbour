import { Prisma } from '@/generated/prisma';
import { prisma } from './db';
import { phonePlatform } from './account-device';

const sqlite = () => process.env.HARBOR_DATABASE_URL?.startsWith('file:');
type Bucket = { day: string; n: bigint; seconds: bigint };

// Both production timestamps and the test adapter's epoch milliseconds represent UTC.
export function daily(source: 'users' | 'actions' | 'voice', from: Date, until: Date) {
  const table =
    source === 'users'
      ? Prisma.sql`"User"`
      : source === 'actions'
        ? Prisma.sql`"AssistantAction"`
        : Prisma.sql`"UserMemory"`;
  const timestamp = source === 'voice' ? Prisma.sql`"updatedAt"` : Prisma.sql`"createdAt"`;
  const day = sqlite()
    ? Prisma.sql`strftime('%Y-%m-%d', ${timestamp}/1000, 'unixepoch')`
    : Prisma.sql`to_char(${timestamp}, 'YYYY-MM-DD')`;
  const filter =
    source === 'users'
      ? Prisma.sql`AND "deletedAt" IS NULL`
      : source === 'voice'
        ? Prisma.sql`AND kind = 'voice_usage'`
        : Prisma.empty;
  const seconds = source === 'voice' ? Prisma.sql`CAST(SUM(${voiceSeconds()}) AS BIGINT)` : Prisma.sql`0`;
  return prisma.$queryRaw<Bucket[]>`SELECT ${day} AS day, COUNT(*) AS n, ${seconds} AS seconds
    FROM ${table} WHERE ${timestamp} >= ${from} AND ${timestamp} < ${until} ${filter} GROUP BY 1`;
}

// Match normalizeVoiceSeconds for stored durations, including the four-hour per-session limit.
export function voiceSeconds() {
  return sqlite()
    ? Prisma.sql`min(14400,max(0,round(CAST(value AS REAL))))`
    : Prisma.sql`CASE WHEN trim(value) ~ '^[0-9]+([.][0-9]+)?$'
        THEN least(14400,round(CAST(value AS numeric))) ELSE 0 END`;
}

export function activeWhere(since: Date, until: Date): Prisma.UserWhereInput {
  const createdAt = { gte: since, lt: until };
  return {
    OR: [
      { updatedAt: createdAt },
      { voiceSessions: { some: { createdAt } } },
      { assistantActions: { some: { createdAt } } },
      { activityLogs: { some: { createdAt } } },
      { memories: { some: { kind: 'voice_usage', updatedAt: createdAt } } },
    ],
  };
}

export function deviceCategory(model?: string, platform?: string, report?: string | null, fallback?: string | null) {
  const recorded = [model, platform, report];
  const phone = recorded.map(phonePlatform).find(Boolean);
  const other = recorded.some((value) => /ipad|ipod|macos|windows|linux/i.test(value ?? ''));
  return phone ?? (other ? null : phonePlatform(fallback));
}

export async function countDevices(now: Date) {
  // Group device evidence without loading user profiles.
  const report = sqlite()
    ? Prisma.sql`CASE WHEN json_valid(b.metadata) THEN json_extract(b.metadata, '$.deviceModel') END`
    : Prisma.sql`substring(b.metadata from '"deviceModel"[[:space:]]*:[[:space:]]*"([^"]*)"')`;
  const hints = Prisma.sql`
    WITH hints AS (
      SELECT substr(trim(m.value),1,100) AS model, substr(trim(p.value),1,100) AS platform,
        (SELECT ${report} FROM "Feedback" f JOIN "BugReport" b ON b.id=f.id
          WHERE f."userId"=u.id AND b."expiresAt" > ${now}
          ORDER BY f."createdAt" DESC, f.id DESC LIMIT 1) AS report,
        coalesce(nullif(substr(trim(l.value),1,100),''),
          (SELECT s."userAgent" FROM "PushSubscription" s WHERE s."userId"=u.id ORDER BY s."updatedAt" DESC LIMIT 1)) AS fallback
      FROM "User" u LEFT JOIN "UserMemory" m ON m."userId"=u.id AND m.key='device:model'
      LEFT JOIN "UserMemory" p ON p."userId"=u.id AND p.key='device:platform'
      LEFT JOIN "UserMemory" l ON l."userId"=u.id AND l.key='device:login'
      WHERE u."deletedAt" IS NULL)`;
  const counts = { iPhone: 0, Android: 0, otherOrUnknown: 0 };
  if (!sqlite()) {
    // Match phonePlatform in priority order. Return at most three rows even with unique user agents.
    const phone = (field: Prisma.Sql) => Prisma.sql`CASE
      WHEN ${field} ~* '(^|[^[:alnum:]_])android([^[:alnum:]_]|$)' THEN 'Android'
      WHEN ${field} ILIKE '%iphone%' THEN 'iPhone' END`;
    const groups = await prisma.$queryRaw<Array<{ category: keyof typeof counts; n: bigint }>>`
      ${hints}
      SELECT coalesce(${phone(Prisma.sql`model`)}, ${phone(Prisma.sql`platform`)}, ${phone(Prisma.sql`report`)},
        CASE WHEN concat_ws(' ',model,platform,report) ~* 'ipad|ipod|macos|windows|linux'
          THEN 'otherOrUnknown' ELSE ${phone(Prisma.sql`fallback`)} END, 'otherOrUnknown') AS category,
        COUNT(*) AS n FROM hints GROUP BY 1`;
    for (const group of groups) counts[group.category] = Number(group.n);
    return counts;
  }
  // SQLite has no built-in regular expression matcher.
  const rows = await prisma.$queryRaw<
    Array<{ model: string | null; platform: string | null; report: string | null; fallback: string | null; n: bigint }>
  >`
    ${hints} SELECT model,platform,report,fallback,COUNT(*) AS n FROM hints GROUP BY 1,2,3,4`;
  for (const row of rows) {
    const category = deviceCategory(row.model ?? undefined, row.platform ?? undefined, row.report, row.fallback);
    counts[category ?? 'otherOrUnknown'] += Number(row.n);
  }
  return counts;
}
