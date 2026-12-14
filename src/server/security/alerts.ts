import { prisma } from '@/server/db';
import { log } from '@/lib/logger';
import { emailProvider } from '@/providers';
import { adminEmails } from '@/server/admin-allowlist';
import { renderEmail } from '@/server/email/template';
import { adminAppUrl } from '@/lib/admin-app-url';
import { flushSecurityEvents } from './events';

// Security alerts: fixed rules over the event log, evaluated about once a minute (by the health tick
// and shortly after any event is written). A rule that fires creates one SecurityAlert per subject per
// hour, shown in the admin app and emailed to SECURITY_ALERT_EMAILS (default: the administrators).

const MINUTE = 60_000;
const WINDOW_MS = 15 * MINUTE;

export const SECURITY_ALERT_RULES = {
  account_bruteforce: { label: 'Repeated failed sign-ins on one account', severity: 'high', threshold: 8 },
  password_spray: { label: 'One address trying many accounts', severity: 'high', threshold: 5 },
  signup_burst: { label: 'Many sign-ups from one address', severity: 'warn', threshold: 4 },
  bot_check_burst: { label: 'Many failed sign-up bot checks', severity: 'warn', threshold: 10 },
  reset_probe: { label: 'Password resets for unknown addresses', severity: 'warn', threshold: 5 },
  admin_probe: { label: 'Failed or unauthorised admin sign-in attempts', severity: 'high', threshold: 3 },
  admin_new_device: { label: 'Admin sign-in from a new device or address', severity: 'high', threshold: 1 },
  cross_site_burst: { label: 'Many cross-site writes refused', severity: 'warn', threshold: 20 },
  csp_burst: { label: 'Many Content Security Policy violations', severity: 'warn', threshold: 30 },
  unauthorized_burst: { label: 'One address sending many unauthenticated requests', severity: 'warn', threshold: 100 },
  ai_cost_spike: { label: 'High AI spend by one account today', severity: 'warn', threshold: 5 },
} as const;
export type SecurityAlertRule = keyof typeof SECURITY_ALERT_RULES;

/** Dollars of AI spend by one account in a UTC day that raises ai_cost_spike. SECURITY_ALERT_AI_COST_USD, default 5. */
export function aiCostAlertUsd(env: Record<string, string | undefined> = process.env) {
  const value = Number(env.SECURITY_ALERT_AI_COST_USD);
  return Number.isFinite(value) && value > 0 ? value : SECURITY_ALERT_RULES.ai_cost_spike.threshold;
}

/** Days an event is kept. SECURITY_EVENT_RETENTION_DAYS, default 90, between 7 and 730. */
export function securityRetentionDays(env: Record<string, string | undefined> = process.env) {
  const value = Number(env.SECURITY_EVENT_RETENTION_DAYS);
  return Number.isFinite(value) && value > 0 ? Math.min(Math.max(Math.round(value), 7), 730) : 90;
}

/** Who is emailed: SECURITY_ALERT_EMAILS (comma-separated), else the administrators; "off" sends nothing. */
export function securityAlertRecipients(env: Record<string, string | undefined> = process.env) {
  const configured = env.SECURITY_ALERT_EMAILS?.trim();
  if (configured?.toLowerCase() === 'off') return [];
  if (configured) return [...new Set(configured.split(',').map((value) => value.trim().toLowerCase()).filter((value) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)))];
  return [...adminEmails()];
}

type Candidate = { rule: SecurityAlertRule; subject: string; summary: string; detail: Record<string, string | number | null>; bucket?: string };

const hourBucket = (now: Date) => now.toISOString().slice(0, 13);
const dayBucket = (now: Date) => now.toISOString().slice(0, 10);
const sum = (rows: Array<{ _sum: { count: number | null } }>) => rows.reduce((total, row) => total + (row._sum.count ?? 0), 0);

async function candidates(now: Date): Promise<Candidate[]> {
  const since = new Date(now.getTime() - WINDOW_MS);
  const hourAgo = new Date(now.getTime() - 60 * MINUTE);
  const rules = SECURITY_ALERT_RULES;
  const found: Candidate[] = [];
  const recent = { createdAt: { gte: since } };
  // Folded events carry a count and stay current through lastSeenAt.
  const recentFolded = { lastSeenAt: { gte: since } };

  const [failedLogins, signups, botChecks, resetProbes, adminProbes, crossSite, csp, unauthorized, adminLogins] = await Promise.all([
    prisma.securityEvent.findMany({ where: { type: 'auth.login.failed', ...recent }, select: { accountRef: true, ipRef: true, ipHint: true, userId: true }, take: 5000 }),
    prisma.securityEvent.groupBy({ by: ['ipRef', 'ipHint'], where: { type: 'auth.signup.created', createdAt: { gte: hourAgo }, ipRef: { not: null } }, _count: { _all: true } }),
    prisma.securityEvent.count({ where: { type: 'auth.signup.bot_check_failed', ...recent } }),
    prisma.securityEvent.groupBy({ by: ['ipRef', 'ipHint'], where: { type: 'auth.password.reset_unknown', ...recent, ipRef: { not: null } }, _count: { _all: true } }),
    prisma.securityEvent.groupBy({ by: ['ipRef', 'ipHint'], where: { type: { in: ['admin.login.failed', 'admin.login.not_allowed'] }, ...recent }, _count: { _all: true } }),
    prisma.securityEvent.groupBy({ by: ['type'], where: { type: 'request.cross_site_blocked', ...recentFolded }, _sum: { count: true } }),
    prisma.securityEvent.groupBy({ by: ['type'], where: { type: 'csp.violation', ...recentFolded }, _sum: { count: true } }),
    prisma.securityEvent.groupBy({ by: ['ipRef', 'ipHint'], where: { type: 'request.unauthorized', ...recentFolded, ipRef: { not: null } }, _sum: { count: true } }),
    prisma.securityEvent.findMany({ where: { type: 'admin.login.success', ...recent, userId: { not: null } }, select: { id: true, userId: true, ipRef: true, ipHint: true, device: true, createdAt: true } }),
  ]);

  // One account, many wrong passwords.
  const byAccount = new Map<string, { count: number; userId: string | null }>();
  for (const row of failedLogins) {
    if (!row.accountRef) continue;
    const entry = byAccount.get(row.accountRef) ?? { count: 0, userId: null };
    entry.count += 1; entry.userId ??= row.userId;
    byAccount.set(row.accountRef, entry);
  }
  for (const [accountRef, entry] of byAccount) {
    if (entry.count >= rules.account_bruteforce.threshold) found.push({
      rule: 'account_bruteforce', subject: accountRef, summary: `${entry.count} failed sign-ins on one account in 15 minutes`,
      detail: { failures: entry.count, accountRef, userId: entry.userId },
    });
  }
  // One address, many accounts.
  const byAddress = new Map<string, { accounts: Set<string>; hint: string | null }>();
  for (const row of failedLogins) {
    if (!row.ipRef || !row.accountRef) continue;
    const entry = byAddress.get(row.ipRef) ?? { accounts: new Set<string>(), hint: row.ipHint };
    entry.accounts.add(row.accountRef);
    byAddress.set(row.ipRef, entry);
  }
  for (const [ipRef, entry] of byAddress) {
    if (entry.accounts.size >= rules.password_spray.threshold) found.push({
      rule: 'password_spray', subject: ipRef, summary: `Address ${entry.hint ?? 'unknown'} failed to sign in to ${entry.accounts.size} different accounts in 15 minutes`,
      detail: { accounts: entry.accounts.size, ipRef, address: entry.hint },
    });
  }
  for (const row of signups) {
    if (row._count._all >= rules.signup_burst.threshold) found.push({
      rule: 'signup_burst', subject: row.ipRef!, summary: `${row._count._all} accounts created from address ${row.ipHint ?? 'unknown'} in an hour`,
      detail: { signups: row._count._all, ipRef: row.ipRef, address: row.ipHint },
    });
  }
  if (botChecks >= rules.bot_check_burst.threshold) found.push({
    rule: 'bot_check_burst', subject: 'all', summary: `${botChecks} sign-up bot checks failed in 15 minutes`, detail: { failures: botChecks },
  });
  for (const row of resetProbes) {
    if (row._count._all >= rules.reset_probe.threshold) found.push({
      rule: 'reset_probe', subject: row.ipRef!, summary: `Address ${row.ipHint ?? 'unknown'} asked to reset ${row._count._all} addresses with no account in 15 minutes`,
      detail: { requests: row._count._all, ipRef: row.ipRef, address: row.ipHint },
    });
  }
  for (const row of adminProbes) {
    if (row._count._all >= rules.admin_probe.threshold) found.push({
      rule: 'admin_probe', subject: row.ipRef ?? 'unknown', summary: `${row._count._all} failed or unauthorised admin sign-in attempts from ${row.ipHint ?? 'an unknown address'} in 15 minutes`,
      detail: { attempts: row._count._all, ipRef: row.ipRef, address: row.ipHint },
    });
  }
  const crossSiteTotal = sum(crossSite);
  if (crossSiteTotal >= rules.cross_site_burst.threshold) found.push({
    rule: 'cross_site_burst', subject: 'all', summary: `${crossSiteTotal} cross-site writes refused in 15 minutes`, detail: { refused: crossSiteTotal },
  });
  const cspTotal = sum(csp);
  if (cspTotal >= rules.csp_burst.threshold) found.push({
    rule: 'csp_burst', subject: 'all', summary: `${cspTotal} Content Security Policy violations reported in 15 minutes`, detail: { violations: cspTotal },
  });
  for (const row of unauthorized) {
    const total = row._sum.count ?? 0;
    if (total >= rules.unauthorized_burst.threshold) found.push({
      rule: 'unauthorized_burst', subject: row.ipRef!, summary: `Address ${row.ipHint ?? 'unknown'} sent ${total} requests without a valid session in 15 minutes`,
      detail: { requests: total, ipRef: row.ipRef, address: row.ipHint },
    });
  }
  // An admin signing in from somewhere they have not signed in from in the last 30 days. An admin with
  // no earlier sign-in on record is not flagged, so turning this feature on does not alert on everyone.
  for (const login of adminLogins) {
    const earlier = await prisma.securityEvent.findMany({
      where: { type: 'admin.login.success', userId: login.userId, createdAt: { lt: login.createdAt, gte: new Date(login.createdAt.getTime() - 30 * 24 * 60 * MINUTE) } },
      select: { ipRef: true, device: true }, take: 500,
    });
    if (!earlier.length || earlier.some((row) => row.ipRef === login.ipRef && row.device === login.device)) continue;
    found.push({
      rule: 'admin_new_device', subject: `${login.userId}:${login.ipRef ?? 'unknown'}:${login.device ?? 'unknown'}`, bucket: dayBucket(now),
      summary: `Admin sign-in from a new device or address (${login.device ?? 'unknown device'}, ${login.ipHint ?? 'unknown address'})`,
      detail: { userId: login.userId, ipRef: login.ipRef, address: login.ipHint, device: login.device },
    });
  }
  // AI spend by one account since the start of the UTC day.
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const limit = aiCostAlertUsd();
  const spend = await prisma.aiApiReceipt.groupBy({ by: ['userId'], where: { createdAt: { gte: dayStart }, userId: { not: null } }, _sum: { costUsd: true } });
  for (const row of spend) {
    const cost = row._sum.costUsd ?? 0;
    if (cost >= limit) found.push({
      rule: 'ai_cost_spike', subject: row.userId!, bucket: dayBucket(now), summary: `One account has used $${cost.toFixed(2)} of AI today`,
      detail: { userId: row.userId, costUsd: Math.round(cost * 100) / 100 },
    });
  }
  return found;
}

let lastPruneAt = 0;
async function pruneOldRecords(now: Date) {
  if (now.getTime() - lastPruneAt < 60 * MINUTE) return;
  lastPruneAt = now.getTime();
  const day = 24 * 60 * MINUTE;
  await prisma.securityEvent.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - securityRetentionDays() * day) } } });
  await prisma.securityAlert.deleteMany({ where: { createdAt: { lt: new Date(now.getTime() - 365 * day) } } });
}

async function emailAlerts(alerts: Array<{ id: string; rule: string; summary: string }>) {
  const recipients = securityAlertRecipients();
  if (!alerts.length || !recipients.length) return;
  const link = adminAppUrl('/security');
  const message = renderEmail({
    preheader: alerts[0].summary,
    heading: alerts.length === 1 ? 'Security alert' : `${alerts.length} security alerts`,
    intro: 'Nexdo security monitoring noticed the following. Review it in Nexdo Admin → Security.',
    sections: [{ title: 'What happened', items: alerts.map((alert) => alert.summary) }],
    ...(link ? { action: { label: 'Open Security', url: link.href } } : {}),
    footerNote: "You're receiving this because you are a Nexdo administrator. Set SECURITY_ALERT_EMAILS to change who gets these.",
    supportContact: false,
  });
  const subject = alerts.length === 1 ? `Nexdo security alert: ${alerts[0].summary}`.slice(0, 150) : `Nexdo: ${alerts.length} security alerts`;
  let sent = false;
  for (const to of recipients) {
    const result = await emailProvider.send({ to, subject, ...message }).catch(() => ({ status: 'FAILED' as const }));
    sent = sent || result.status === 'SENT';
  }
  if (sent) await prisma.securityAlert.updateMany({ where: { id: { in: alerts.map((alert) => alert.id) } }, data: { emailedAt: new Date() } });
  else log('warn', 'security_alert_email_failed', { alerts: alerts.length });
}

/** Runs every rule once. Safe to call from several instances at once: dedupeKey admits one alert per subject per window. */
export async function evaluateSecurityAlerts(now = new Date()) {
  await flushSecurityEvents();
  const created: Array<{ id: string; rule: string; summary: string }> = [];
  for (const candidate of await candidates(now)) {
    const rule = SECURITY_ALERT_RULES[candidate.rule];
    const dedupeKey = `${candidate.rule}:${candidate.subject}:${candidate.bucket ?? hourBucket(now)}`;
    // Looked up first so a condition that lasts all hour does not log a database error every minute;
    // the unique key still decides when two instances get here together.
    if (await prisma.securityAlert.findUnique({ where: { dedupeKey }, select: { id: true } })) continue;
    try {
      const alert = await prisma.securityAlert.create({ data: { rule: candidate.rule, severity: rule.severity, summary: candidate.summary.slice(0, 300), detail: JSON.stringify(candidate.detail), dedupeKey } });
      created.push({ id: alert.id, rule: alert.rule, summary: alert.summary });
    } catch (error) {
      // P2002: this alert was already raised in this window.
      if (!(error && typeof error === 'object' && 'code' in error && error.code === 'P2002')) throw error;
    }
  }
  await emailAlerts(created);
  await pruneOldRecords(now).catch(() => log('warn', 'security_retention_failed'));
  return { created: created.length };
}

let lastRunAt = 0;
let running = false;
/** At most one evaluation a minute per server instance; never throws. */
export function evaluateSecurityAlertsSoon() {
  const now = Date.now();
  if (running || now - lastRunAt < MINUTE) return;
  lastRunAt = now; running = true;
  void evaluateSecurityAlerts().catch(() => log('warn', 'security_alert_evaluation_failed')).finally(() => { running = false; });
}
