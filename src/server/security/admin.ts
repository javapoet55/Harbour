import { createHash } from 'node:crypto';
import { prisma } from '@/server/db';
import type { Prisma } from '@/generated/prisma';
import { adminAudit } from '@/server/admin-audit';
import { isAdminEmail } from '@/server/admin-allowlist';
import { aiDailyLimit } from '@/server/ai-quota';
import { revokeAllSessions, sessionActive } from '@/server/session-store';
import { SECURITY_ALERT_RULES, aiCostAlertUsd, type SecurityAlertRule } from './alerts';
import { adminNames } from './blocks';
import { SECURITY_EVENT_TYPES, flushSecurityEvents, type SecurityEventType } from './events';

// Everything the admin app's Security pages read and do. Reads never return a session id, a raw address
// or a credential; every change is written to the admin audit trail (HealthAudit) with who did it.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
const round2 = (value: number) => Math.round(value * 100) / 100;

async function usersById(ids: Array<string | null | undefined>) {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (!unique.length) return new Map<string, { id: string; name: string; email: string }>();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true } });
  return new Map(users.map((user) => [user.id, user]));
}

function parseDetail(value: string | null) {
  if (!value) return {} as Record<string, string | number | boolean | null>;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, string | number | boolean | null> : {};
  } catch { return {}; }
}

const eventLabel = (type: string) => SECURITY_EVENT_TYPES[type as SecurityEventType] ?? type;

// ---------------------------------------------------------------- overview

const TILES = [
  { key: 'failedSignIns', label: 'Failed sign-ins', types: ['auth.login.failed', 'auth.apple.failed'] },
  { key: 'signIns', label: 'Successful sign-ins', types: ['auth.login.success', 'auth.apple.success'] },
  { key: 'signUps', label: 'New accounts', types: ['auth.signup.created'] },
  { key: 'refused', label: 'Requests refused', types: ['auth.rate_limited', 'access.blocked', 'request.cross_site_blocked', 'auth.signup.bot_check_failed', 'auth.signup.email_rejected', 'auth.login.suspended'] },
  { key: 'unauthorized', label: 'Requests without a session', types: ['request.unauthorized', 'request.forbidden'] },
  { key: 'cspViolations', label: 'CSP violations', types: ['csp.violation'] },
  { key: 'adminSignIns', label: 'Admin sign-ins', types: ['admin.login.success'] },
  { key: 'adminFailures', label: 'Admin sign-in failures', types: ['admin.login.failed', 'admin.login.not_allowed', 'admin.login.rate_limited'] },
] as const;

async function totalsByType(from: Date, to: Date) {
  const rows = await prisma.securityEvent.groupBy({ by: ['type'], where: { lastSeenAt: { gte: from, lt: to } }, _sum: { count: true } });
  return new Map(rows.map((row) => [row.type, row._sum.count ?? 0]));
}

export async function securityOverview(now = new Date()) {
  await flushSecurityEvents();
  const dayAgo = new Date(now.getTime() - DAY);
  const weekBefore = new Date(dayAgo.getTime() - 7 * DAY);
  const [today, baseline, openAlerts, failed, sessionsByAddress] = await Promise.all([
    totalsByType(dayAgo, new Date(now.getTime() + 1000)),
    totalsByType(weekBefore, dayAgo),
    prisma.securityAlert.findMany({ where: { status: { in: ['OPEN', 'ACKNOWLEDGED'] } }, orderBy: { createdAt: 'desc' }, take: 20 }),
    prisma.securityEvent.findMany({ where: { type: 'auth.login.failed', createdAt: { gte: dayAgo } }, select: { accountRef: true, ipRef: true, ipHint: true, userId: true }, take: 20_000 }),
    // Accounts that signed in or were created from the same address in the last 7 days.
    prisma.securityEvent.findMany({ where: { type: { in: ['auth.login.success', 'auth.signup.created', 'auth.apple.success'] }, createdAt: { gte: new Date(now.getTime() - 7 * DAY) }, ipRef: { not: null }, userId: { not: null } }, select: { ipRef: true, ipHint: true, userId: true }, take: 20_000 }),
  ]);
  const total = (totals: Map<string, number>, types: readonly string[]) => types.reduce((value, type) => value + (totals.get(type) ?? 0), 0);
  const tiles = TILES.map((tile) => ({ key: tile.key, label: tile.label, last24h: total(today, tile.types), dailyAverage7d: Math.round(total(baseline, tile.types) / 7 * 10) / 10 }));

  const addresses = new Map<string, { ipRef: string; address: string; failures: number; accounts: Set<string> }>();
  const accounts = new Map<string, { accountRef: string; userId: string | null; failures: number; addresses: Set<string> }>();
  for (const row of failed) {
    if (row.ipRef) {
      const entry = addresses.get(row.ipRef) ?? { ipRef: row.ipRef, address: row.ipHint ?? 'Unknown', failures: 0, accounts: new Set<string>() };
      entry.failures += 1; if (row.accountRef) entry.accounts.add(row.accountRef);
      addresses.set(row.ipRef, entry);
    }
    if (row.accountRef) {
      const entry = accounts.get(row.accountRef) ?? { accountRef: row.accountRef, userId: null, failures: 0, addresses: new Set<string>() };
      entry.failures += 1; entry.userId ??= row.userId; if (row.ipRef) entry.addresses.add(row.ipRef);
      accounts.set(row.accountRef, entry);
    }
  }
  const shared = new Map<string, { ipRef: string; address: string; users: Set<string> }>();
  for (const row of sessionsByAddress) {
    const entry = shared.get(row.ipRef!) ?? { ipRef: row.ipRef!, address: row.ipHint ?? 'Unknown', users: new Set<string>() };
    entry.users.add(row.userId!);
    shared.set(row.ipRef!, entry);
  }
  const topAccounts = [...accounts.values()].sort((a, b) => b.failures - a.failures).slice(0, 10);
  const users = await usersById(topAccounts.map((row) => row.userId));
  return {
    generatedAt: now.toISOString(),
    tiles,
    alerts: await presentAlerts(openAlerts),
    watch: {
      addressesByFailedSignIns: [...addresses.values()].sort((a, b) => b.failures - a.failures).slice(0, 10)
        .map((row) => ({ ipRef: row.ipRef, address: row.address, failures: row.failures, accounts: row.accounts.size })),
      accountsByFailedSignIns: topAccounts.map((row) => ({
        accountRef: row.accountRef, failures: row.failures, addresses: row.addresses.size,
        user: row.userId ? users.get(row.userId) ?? null : null, // null: no account has this address.
      })),
      addressesWithManyAccounts: [...shared.values()].filter((row) => row.users.size >= 3).sort((a, b) => b.users.size - a.users.size).slice(0, 10)
        .map((row) => ({ ipRef: row.ipRef, address: row.address, accounts: row.users.size })),
    },
  };
}

// ---------------------------------------------------------------- event feed

export type EventFilter = { type?: string; outcome?: string; userId?: string; ipRef?: string; accountRef?: string; from?: Date; to?: Date; cursor?: string };
export const EVENT_PAGE_SIZE = 50;

export async function listSecurityEvents(filter: EventFilter) {
  await flushSecurityEvents();
  const where: Prisma.SecurityEventWhereInput = {
    ...(filter.type ? { type: filter.type.endsWith('.') ? { startsWith: filter.type } : filter.type } : {}),
    ...(filter.outcome ? { outcome: filter.outcome } : {}),
    ...(filter.userId ? { userId: filter.userId } : {}),
    ...(filter.ipRef ? { ipRef: filter.ipRef } : {}),
    ...(filter.accountRef ? { accountRef: filter.accountRef } : {}),
    ...(filter.from || filter.to ? { lastSeenAt: { ...(filter.from ? { gte: filter.from } : {}), ...(filter.to ? { lt: filter.to } : {}) } } : {}),
  };
  const rows = await prisma.securityEvent.findMany({
    where, orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }], take: EVENT_PAGE_SIZE + 1,
    ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  const page = rows.slice(0, EVENT_PAGE_SIZE);
  return {
    events: page.map(presentEvent),
    nextCursor: rows.length > EVENT_PAGE_SIZE ? page[page.length - 1].id : null,
    types: Object.entries(SECURITY_EVENT_TYPES).map(([type, label]) => ({ type, label })),
  };
}

type EventRow = Prisma.SecurityEventGetPayload<{ include: { user: { select: { id: true; name: true; email: true } } } }>;
function presentEvent(row: EventRow) {
  return {
    id: row.id, at: row.lastSeenAt.toISOString(), firstAt: row.createdAt.toISOString(), type: row.type, label: eventLabel(row.type),
    outcome: row.outcome, severity: row.severity, count: row.count,
    user: row.user, accountRef: row.accountRef, ipRef: row.ipRef, address: row.ipHint, device: row.device, route: row.route,
    detail: parseDetail(row.detail),
  };
}

// ---------------------------------------------------------------- one user

/** A stable short name for a session that is not its id (the id is the bearer of the cookie). */
const sessionKey = (id: string) => createHash('sha256').update(`session-key:${id}`).digest('hex').slice(0, 12);

export async function userSecurity(userId: string, now = new Date()) {
  await flushSecurityEvents();
  const user = await prisma.user.findFirst({
    where: { id: userId, deletedAt: null },
    select: { id: true, name: true, email: true, createdAt: true, emailVerifiedAt: true, suspendedAt: true, suspendedReason: true, passwordResetRequiredAt: true, sessionsRevokedAt: true },
  });
  if (!user) return null;
  const monthAgo = new Date(now.getTime() - 30 * DAY);
  const [sessions, events, monthly] = await Promise.all([
    prisma.userSession.findMany({ where: { userId }, orderBy: { lastSeenAt: 'desc' }, take: 50 }),
    prisma.securityEvent.findMany({ where: { userId }, orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }], take: 30, include: { user: { select: { id: true, name: true, email: true } } } }),
    prisma.securityEvent.findMany({ where: { userId, createdAt: { gte: monthAgo } }, select: { type: true, ipRef: true, count: true }, take: 20_000 }),
  ]);
  const count = (types: string[]) => monthly.filter((row) => types.includes(row.type)).reduce((value, row) => value + row.count, 0);
  return {
    user: {
      id: user.id, name: user.name, email: user.email, createdAt: user.createdAt.toISOString(), verified: Boolean(user.emailVerifiedAt),
      admin: isAdminEmail(user.email),
      suspendedAt: user.suspendedAt?.toISOString() ?? null, suspendedReason: user.suspendedReason,
      passwordResetRequiredAt: user.passwordResetRequiredAt?.toISOString() ?? null,
      signedOutEverywhereAt: user.sessionsRevokedAt?.toISOString() ?? null,
    },
    sessions: sessions.filter((session) => sessionActive(session, now)).map((session) => ({
      key: sessionKey(session.id), startedAt: session.createdAt.toISOString(), lastSeenAt: session.lastSeenAt.toISOString(),
      expiresAt: session.expiresAt.toISOString(), address: session.ipHint, device: session.device,
    })),
    last30Days: {
      signIns: count(['auth.login.success', 'auth.apple.success']),
      failedSignIns: count(['auth.login.failed', 'auth.apple.failed']),
      refused: count(['auth.rate_limited', 'access.blocked', 'auth.login.suspended', 'auth.login.reset_required']),
      addresses: new Set(monthly.map((row) => row.ipRef).filter(Boolean)).size,
    },
    events: events.map(presentEvent),
  };
}

export const USER_SECURITY_ACTIONS = ['revoke_sessions', 'suspend', 'unsuspend', 'require_password_reset', 'clear_password_reset'] as const;
export type UserSecurityAction = (typeof USER_SECURITY_ACTIONS)[number];

/**
 * Applies one action to an account and records it in the audit trail. Throws NOT_FOUND, or
 * PROTECTED_ACCOUNT when asked to suspend an administrator (including yourself): an admin account is
 * removed from NEXDO_ADMIN_EMAILS first, so one admin session cannot lock every administrator out.
 */
export async function applyUserSecurityAction(admin: { id: string }, userId: string, action: UserSecurityAction, reason: string) {
  const user = await prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, email: true } });
  if (!user) throw new Error('NOT_FOUND');
  const note = reason.trim().slice(0, 300);
  const now = new Date();
  if (action === 'suspend') {
    if (user.id === admin.id || isAdminEmail(user.email)) throw new Error('PROTECTED_ACCOUNT');
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { suspendedAt: now, suspendedReason: note || null } });
      await revokeAllSessions(userId, tx, now);
    });
  } else if (action === 'unsuspend') {
    await prisma.user.update({ where: { id: userId }, data: { suspendedAt: null, suspendedReason: null } });
  } else if (action === 'require_password_reset') {
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { passwordResetRequiredAt: now } });
      await revokeAllSessions(userId, tx, now);
    });
  } else if (action === 'clear_password_reset') {
    await prisma.user.update({ where: { id: userId }, data: { passwordResetRequiredAt: null } });
  } else {
    await revokeAllSessions(userId, prisma, now);
  }
  await adminAudit(admin.id, `ADMIN_SECURITY_${action.toUpperCase()}`, userId, note || 'No reason given');
}

// ---------------------------------------------------------------- alerts

type AlertRow = Prisma.SecurityAlertGetPayload<object>;
async function presentAlerts(rows: AlertRow[]) {
  const details = rows.map((row) => parseDetail(row.detail));
  const [users, handlers] = await Promise.all([
    usersById(details.map((detail) => (typeof detail.userId === 'string' ? detail.userId : null))),
    adminNames(rows.flatMap((row) => (row.handledById ? [row.handledById] : []))),
  ]);
  return rows.map((row, index) => {
    const detail = details[index];
    return {
      id: row.id, createdAt: row.createdAt.toISOString(), rule: row.rule,
      ruleLabel: SECURITY_ALERT_RULES[row.rule as SecurityAlertRule]?.label ?? row.rule,
      severity: row.severity, summary: row.summary, status: row.status,
      user: typeof detail.userId === 'string' ? users.get(detail.userId) ?? null : null,
      ipRef: typeof detail.ipRef === 'string' ? detail.ipRef : null,
      address: typeof detail.address === 'string' ? detail.address : null,
      accountRef: typeof detail.accountRef === 'string' ? detail.accountRef : null,
      handledBy: row.handledById ? handlers.get(row.handledById) ?? 'Unknown' : null,
      handledAt: row.handledAt?.toISOString() ?? null, emailed: Boolean(row.emailedAt),
    };
  });
}

export async function listSecurityAlerts(options: { includeResolved?: boolean } = {}) {
  const rows = await prisma.securityAlert.findMany({
    where: options.includeResolved ? {} : { status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    orderBy: { createdAt: 'desc' }, take: 100,
  });
  return { alerts: await presentAlerts(rows), rules: Object.entries(SECURITY_ALERT_RULES).map(([rule, value]) => ({ rule, label: value.label, severity: value.severity, threshold: rule === 'ai_cost_spike' ? aiCostAlertUsd() : value.threshold })) };
}

export async function handleSecurityAlert(admin: { id: string }, id: string, action: 'acknowledge' | 'resolve') {
  const status = action === 'resolve' ? 'RESOLVED' : 'ACKNOWLEDGED';
  const updated = await prisma.securityAlert.updateMany({ where: { id, status: { not: 'RESOLVED' } }, data: { status, handledById: admin.id, handledAt: new Date() } });
  if (updated.count !== 1) return false;
  await adminAudit(admin.id, `ADMIN_SECURITY_ALERT_${status}`, id, 'Security alert handled');
  return true;
}

// ---------------------------------------------------------------- admin audit trail

const shortTarget = (value: string) => (/^(ip|email):[a-f0-9]{16,}$/.test(value) ? `${value.slice(0, value.indexOf(':') + 9)}…` : value.slice(0, 80));
export const AUDIT_PAGE_SIZE = 50;

export async function listAdminAudit(cursor?: string) {
  const rows = await prisma.healthAudit.findMany({
    where: { action: { startsWith: 'ADMIN_' } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: AUDIT_PAGE_SIZE + 1,
    ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, AUDIT_PAGE_SIZE);
  const users = await usersById([...page.map((row) => row.actorId), ...page.map((row) => row.targetId)]);
  return {
    entries: page.map((row) => ({
      id: row.id, at: row.createdAt.toISOString(), action: row.action,
      actor: users.get(row.actorId)?.name ?? (row.actorId === 'anonymous' ? 'Not signed in' : 'Unknown'),
      target: users.get(row.targetId) ? `${users.get(row.targetId)!.name} (${users.get(row.targetId)!.email})` : shortTarget(row.targetId),
      targetUserId: users.get(row.targetId)?.id ?? null,
      detail: shortTarget(row.detail),
    })),
    nextCursor: rows.length > AUDIT_PAGE_SIZE ? page[page.length - 1].id : null,
  };
}

// ---------------------------------------------------------------- cost and usage outliers

/** A value is flagged when it is at least `floor` and at least three times the typical (median) account. */
function flag<T extends { value: number }>(rows: T[], floor: number) {
  const values = rows.map((row) => row.value).filter((value) => value > 0).sort((a, b) => a - b);
  const median = values.length ? values[Math.floor((values.length - 1) / 2)] : 0;
  return rows.map((row) => ({ ...row, flagged: row.value >= floor && (values.length < 3 || row.value >= median * 3) }));
}

export async function securityUsage(now = new Date()) {
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const weekAgo = new Date(now.getTime() - 7 * DAY);
  const dayAgo = new Date(now.getTime() - DAY);
  const limit = aiDailyLimit();
  const [spendToday, spendWeek, quota, reminderCalls, nutritionCalls, momentCalls, verifyCodes, resetCodes] = await Promise.all([
    prisma.aiApiReceipt.groupBy({ by: ['userId'], where: { createdAt: { gte: dayStart }, userId: { not: null } }, _sum: { costUsd: true }, _count: { _all: true } }),
    prisma.aiApiReceipt.groupBy({ by: ['userId'], where: { createdAt: { gte: weekAgo }, userId: { not: null } }, _sum: { costUsd: true }, _count: { _all: true } }),
    prisma.aiDailyUsage.findMany({ where: { updatedAt: { gte: dayAgo } }, select: { userId: true, count: true } }),
    prisma.reminderCall.groupBy({ by: ['userId'], where: { createdAt: { gte: weekAgo }, twilioCallSid: { not: null } }, _count: { _all: true } }),
    prisma.nutritionCall.groupBy({ by: ['userId'], where: { createdAt: { gte: weekAgo }, twilioCallSid: { not: null } }, _count: { _all: true } }),
    prisma.momentConnectCall.groupBy({ by: ['userId'], where: { createdAt: { gte: weekAgo }, twilioCallSid: { not: null } }, _count: { _all: true } }),
    prisma.emailVerificationToken.groupBy({ by: ['userId'], where: { createdAt: { gte: dayAgo } }, _count: { _all: true } }),
    prisma.passwordResetToken.groupBy({ by: ['userId'], where: { createdAt: { gte: dayAgo } }, _count: { _all: true } }),
  ]);
  const add = (map: Map<string, number>, rows: Array<{ userId: string; _count: { _all: number } }>) => { for (const row of rows) map.set(row.userId, (map.get(row.userId) ?? 0) + row._count._all); return map; };
  const calls = add(add(add(new Map<string, number>(), reminderCalls), nutritionCalls), momentCalls);
  const codes = add(add(new Map<string, number>(), verifyCodes), resetCodes);
  const quotaByUser = new Map<string, { uses: number; atLimit: number }>();
  for (const row of quota) {
    const entry = quotaByUser.get(row.userId) ?? { uses: 0, atLimit: 0 };
    entry.uses += row.count; if (row.count >= limit) entry.atLimit += 1;
    quotaByUser.set(row.userId, entry);
  }
  const top = <T extends { value: number }>(rows: T[]) => rows.filter((row) => row.value > 0).sort((a, b) => b.value - a.value).slice(0, 10);
  const spendRows = (rows: typeof spendToday) => top(flag(rows.map((row) => ({ userId: row.userId!, value: round2(row._sum.costUsd ?? 0), calls: row._count._all })), 1));
  const tables = {
    aiSpendToday: spendRows(spendToday),
    aiSpend7Days: spendRows(spendWeek),
    aiUsesLastDay: top(flag([...quotaByUser].map(([userId, entry]) => ({ userId, value: entry.uses, featuresAtLimit: entry.atLimit })), limit * 3)),
    phoneCalls7Days: top(flag([...calls].map(([userId, value]) => ({ userId, value })), 10)),
    emailCodesLastDay: top(flag([...codes].map(([userId, value]) => ({ userId, value })), 4)),
  };
  const users = await usersById(Object.values(tables).flatMap((rows) => rows.map((row) => row.userId)));
  const withUser = <T extends { userId: string }>(rows: T[]) => rows.map(({ userId, ...row }) => ({ ...row, user: users.get(userId) ?? { id: userId, name: 'Deleted account', email: '' } }));
  return {
    generatedAt: now.toISOString(), aiDailyLimit: limit, aiCostAlertUsd: aiCostAlertUsd(),
    aiSpendToday: withUser(tables.aiSpendToday), aiSpend7Days: withUser(tables.aiSpend7Days), aiUsesLastDay: withUser(tables.aiUsesLastDay),
    phoneCalls7Days: withUser(tables.phoneCalls7Days), emailCodesLastDay: withUser(tables.emailCodesLastDay),
  };
}
