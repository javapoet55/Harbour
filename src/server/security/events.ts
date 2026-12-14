import { createHash } from 'node:crypto';
import { prisma } from '@/server/db';
import { log } from '@/lib/logger';
import { inc } from '@/lib/metrics';
import { accountRefFor, currentSecurityContext, type SecurityContext } from './refs';

// The security event log. Every sign-in, refusal, limit and admin sign-in is written here by the code
// that decides it, so the admin app's Security pages can show who is doing what. Rules:
//   - Recording never fails or slows the request it observes: errors are swallowed and counted.
//   - Never pass a password, code, token, request body or full email address in `detail`.
//   - Events that can repeat without limit (blocked requests, limit hits, policy reports) are folded:
//     one row per key per time window with a count, held briefly in memory and written in batches.

export const SECURITY_EVENT_TYPES = {
  'auth.login.success': 'Signed in',
  'auth.login.failed': 'Wrong email or password',
  'auth.login.unverified': 'Sign-in before email verification',
  'auth.login.suspended': 'Sign-in refused: account suspended',
  'auth.login.reset_required': 'Sign-in refused: password reset required',
  'auth.apple.success': 'Signed in with Apple',
  'auth.apple.failed': 'Sign in with Apple failed',
  'auth.signup.created': 'Account created',
  'auth.signup.bot_check_failed': 'Sign-up bot check failed',
  'auth.signup.email_rejected': 'Sign-up email rejected',
  'auth.email.verified': 'Email verified',
  'auth.email.verify_failed': 'Wrong email verification code',
  'auth.password.reset_requested': 'Password reset requested',
  'auth.password.reset_unknown': 'Password reset for an unknown address',
  'auth.password.reset_completed': 'Password reset completed',
  'auth.password.reset_failed': 'Wrong password reset code',
  'auth.password.changed': 'Password changed',
  'auth.password.change_failed': 'Wrong current password',
  'auth.logout_everywhere': 'Signed out everywhere',
  'auth.rate_limited': 'Too many attempts',
  'access.blocked': 'Blocked address or domain',
  'request.cross_site_blocked': 'Cross-site write refused',
  'request.unauthorized': 'Request without a valid session',
  'request.forbidden': 'Request refused',
  'csp.violation': 'Content Security Policy violation',
  'ai.quota_reached': 'Daily AI limit reached',
  'admin.login.success': 'Admin signed in',
  'admin.login.failed': 'Wrong admin sign-in code',
  'admin.login.not_allowed': 'Admin code requested for a non-admin address',
  'admin.login.rate_limited': 'Admin sign-in rate limited',
} as const;
export type SecurityEventType = keyof typeof SECURITY_EVENT_TYPES;
export type SecurityOutcome = 'success' | 'failure' | 'blocked' | 'info';
export type SecuritySeverity = 'info' | 'warn' | 'high';
type Detail = Record<string, string | number | boolean | null | undefined>;

export type SecurityEventInput = {
  type: SecurityEventType;
  outcome: SecurityOutcome;
  severity?: SecuritySeverity;
  userId?: string | null;
  /** Stored only as a keyed hash. */
  email?: string | null;
  /** The request being handled, when the caller has it; otherwise it is read from Next's request scope. */
  request?: Request | null;
  /** Overrides the request's own context (the admin frontend forwards its visitor's address). */
  context?: SecurityContext;
  route?: string | null;
  detail?: Detail;
  /** Fold repeats into one row: same `key` within `windowMs` only raises the count. */
  fold?: { key: string; windowMs: number };
};

const defaultSeverity = (outcome: SecurityOutcome): SecuritySeverity => (outcome === 'success' || outcome === 'info' ? 'info' : 'warn');

function safeDetail(detail: Detail | undefined) {
  if (!detail) return null;
  const entries = Object.entries(detail).filter(([, value]) => value !== undefined && value !== null && value !== '')
    .slice(0, 12).map(([key, value]) => [key.slice(0, 40), typeof value === 'string' ? value.slice(0, 200) : value]);
  return entries.length ? JSON.stringify(Object.fromEntries(entries)) : null;
}

function safeAccountRef(email: string | null | undefined) {
  if (!email?.trim()) return null;
  try { return accountRefFor(email); } catch { return null; }
}

type Row = {
  type: string; outcome: string; severity: string; userId: string | null; accountRef: string | null;
  ipRef: string | null; ipHint: string | null; device: string | null; route: string | null; detail: string | null;
};
type Folded = { row: Row; count: number; first: Date; last: Date };
const MAX_FOLDED_KEYS = 1000;
const FLUSH_MS = 5000;
const folded = new Map<string, Folded>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleFlush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => { flushTimer = undefined; void flushSecurityEvents(); }, FLUSH_MS);
  flushTimer.unref?.();
}

/** Writes every folded event waiting in memory. Called on a timer, by the alert tick and by tests. */
export async function flushSecurityEvents() {
  const batch = [...folded.entries()];
  folded.clear();
  for (const [bucketKey, entry] of batch) {
    const update = { count: { increment: entry.count }, lastSeenAt: entry.last };
    const create = { ...entry.row, bucketKey, count: entry.count, createdAt: entry.first, lastSeenAt: entry.last };
    try {
      await prisma.securityEvent.upsert({ where: { bucketKey }, create, update });
    } catch {
      // Two instances created the same bucket at once: the loser adds its count to the winner's row.
      await prisma.securityEvent.update({ where: { bucketKey }, data: update }).catch(() => { inc('security.event_write_failures'); });
    }
  }
}

/** Lets the alert rules run soon after an event. Loaded on demand so this module stays dependency-free. */
function afterWrite() {
  if (process.env.NODE_ENV === 'test') return; // Tests call evaluateSecurityAlerts() themselves.
  void import('./alerts').then((alerts) => alerts.evaluateSecurityAlertsSoon()).catch(() => undefined);
}

export async function recordSecurityEvent(input: SecurityEventInput) {
  try {
    const context = input.context ?? await currentSecurityContext(input.request);
    const row: Row = {
      type: input.type, outcome: input.outcome, severity: input.severity ?? defaultSeverity(input.outcome),
      userId: input.userId ?? null, accountRef: safeAccountRef(input.email),
      ipRef: context.ipRef, ipHint: context.ipHint, device: context.device,
      route: input.route?.slice(0, 120) ?? null, detail: safeDetail(input.detail),
    };
    if (input.fold) {
      const now = new Date();
      const window = Math.floor(now.getTime() / input.fold.windowMs);
      const bucketKey = `${input.type}:${createHash('sha256').update(input.fold.key).digest('hex').slice(0, 24)}:${window}`;
      const existing = folded.get(bucketKey);
      if (existing) { existing.count += 1; existing.last = now; return; }
      if (folded.size >= MAX_FOLDED_KEYS) { inc('security.events_dropped'); return; }
      folded.set(bucketKey, { row, count: 1, first: now, last: now });
      scheduleFlush();
      return;
    }
    await prisma.securityEvent.create({ data: row });
    afterWrite();
  } catch {
    inc('security.event_write_failures');
    log('warn', 'security_event_write_failed', { type: input.type });
  }
}
