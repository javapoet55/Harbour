import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bcrypt from 'bcryptjs';
import { prisma } from '@/server/db';
import { currentUser } from '@/server/auth';
import { resetPassword } from '@/server/account-auth';
import { writeSession } from '@/server/session';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as register } from '@/app/api/auth/register/route';
import { POST as resetRequest } from '@/app/api/auth/password-reset/request/route';
import { POST as cspReport } from '@/app/api/security/csp-report/route';
import { POST as crossSiteReport } from '@/app/api/internal/security/cross-site-report/route';
import { GET as adminEvents } from '@/app/api/admin/security/events/route';
import { crossSiteReportToken } from '@/lib/cross-site-report';
import { applyUserSecurityAction, listAdminAudit, listSecurityEvents, securityOverview, securityUsage, userSecurity } from './admin';
import { evaluateSecurityAlerts, securityAlertRecipients, securityRetentionDays } from './alerts';
import { createBlock, listBlocks, resetBlockCache, revokeBlock } from './blocks';
import { parseCspReport } from './csp-report';
import { flushSecurityEvents, recordSecurityEvent } from './events';
import { accountRefFor, contextForAddress, deviceLabel, ipHintFor, ipRefFor, normalizeAddress } from './refs';

type Cookie = { value: string };
const scope = vi.hoisted(() => ({ jar: new Map<string, { value: string }>(), headers: new Headers() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (key: string) => scope.jar.get(key), set: (key: string, value: string) => scope.jar.set(key, { value }), delete: (key: string) => scope.jar.delete(key) }),
  headers: async () => scope.headers,
}));

const run = `security-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const PASSWORD = 'correct horse battery';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
let serial = 0;
let hash = '';
const nextAddress = () => `198.51.${100 + (serial % 100)}.${1 + (serial++ % 250)}`;

async function account(data: { email?: string } = {}) {
  hash ||= await bcrypt.hash(PASSWORD, 4);
  return prisma.user.create({ data: { email: data.email ?? `${run}-${serial++}@example.test`, name: 'Sam Carter', passwordHash: hash, emailVerifiedAt: new Date(), preference: { create: {} } } });
}
/** A request as the hosting edge delivers it: the visitor's address in the trusted header. */
function request(path: string, body: object, address: string, init: { headers?: Record<string, string> } = {}) {
  const value = new Request(`http://localhost${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-real-ip': address, 'user-agent': CHROME, ...init.headers }, body: JSON.stringify(body) });
  scope.headers = value.headers;
  return value;
}
const signIn = (email: string, password: string, address: string) => login(request('/api/auth/login', { email, password }, address));
const eventsFor = async (where: object) => { await flushSecurityEvents(); return prisma.securityEvent.findMany({ where, orderBy: { createdAt: 'asc' } }); };

beforeEach(() => {
  vi.stubEnv('HARBOR_SESSION_SECRET', 's'.repeat(64));
  vi.stubEnv('SIGNUP_ABUSE_SECRET', 'a'.repeat(64));
  vi.stubEnv('AUTH_TRUSTED_IP_HEADER', 'x-real-ip');
  vi.stubEnv('NEXDO_ADMIN_EMAILS', `${run}-admin@example.test`);
  scope.jar.clear(); scope.headers = new Headers();
  resetBlockCache();
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
afterAll(async () => {
  await flushSecurityEvents();
  await prisma.securityEvent.deleteMany({});
  await prisma.securityAlert.deleteMany({});
  await prisma.securityBlock.deleteMany({});
  // HealthAudit rows stay: the audit trail is append-only (a database trigger refuses deletes).
  await prisma.user.deleteMany({ where: { email: { startsWith: run } } });
});

describe('what a security record holds', () => {
  it('names an address by keyed hash and masked hint, an account by keyed hash, a device by a short label', () => {
    expect(normalizeAddress('203.0.113.77')).toBe('203.0.113.77');
    expect(normalizeAddress('2001:db8:abcd:12:ffff::1')).toBe('2001:db8:abcd:12::/64');
    expect(normalizeAddress('2001:db8:abcd:12::9')).toBe('2001:db8:abcd:12::/64'); // Same customer line, same reference.
    expect(normalizeAddress('not-an-address')).toBeNull();
    expect(ipHintFor('203.0.113.77')).toBe('203.0.113.x');
    expect(ipHintFor('2001:db8:abcd:12::/64')).toBe('2001:db8:abcd::/48');
    expect(ipHintFor('203.0.113.77', { SECURITY_EVENTS_FULL_IP: 'true' })).toBe('203.0.113.77');
    expect(ipRefFor('203.0.113.77')).toMatch(/^ip_[a-f0-9]{32}$/);
    expect(ipRefFor('203.0.113.77')).not.toContain('203');
    expect(accountRefFor(' Sam@Example.Test ')).toBe(accountRefFor('sam@example.test'));
    expect(deviceLabel(CHROME)).toBe('Chrome · Windows');
    expect(deviceLabel('Nexdo/42 CFNetwork/1568 Darwin/24.0')).toBe('iOS app');
    expect(deviceLabel('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1')).toBe('Safari · iPhone');
    expect(deviceLabel(null)).toBeNull();
    expect(contextForAddress('garbage', null)).toEqual({ ipRef: null, ipHint: null, device: null });
  });

  it('never stores the email address, the raw address or a secret passed by mistake in a long detail', async () => {
    const email = `${run}-nobody@example.test`;
    await recordSecurityEvent({ type: 'auth.login.failed', outcome: 'failure', email, context: contextForAddress('203.0.113.77', CHROME), detail: { note: 'x'.repeat(500) } });
    const [row] = await eventsFor({ accountRef: accountRefFor(email) });
    expect(row).toMatchObject({ type: 'auth.login.failed', outcome: 'failure', severity: 'warn', ipHint: '203.0.113.x', device: 'Chrome · Windows', userId: null, count: 1 });
    expect(JSON.stringify(row)).not.toContain(email);
    expect(JSON.stringify(row)).not.toContain('203.0.113.77');
    expect(JSON.parse(row.detail!).note).toHaveLength(200);
  });

  it('folds a repeating event into one row with a count', async () => {
    const key = `${run}-fold`;
    for (let index = 0; index < 5; index++) await recordSecurityEvent({ type: 'request.unauthorized', outcome: 'failure', route: key, fold: { key, windowMs: 10 * 60_000 } });
    expect(await eventsFor({ route: key })).toMatchObject([{ count: 5, type: 'request.unauthorized' }]);
    // A later burst in the same window adds to the same row.
    for (let index = 0; index < 2; index++) await recordSecurityEvent({ type: 'request.unauthorized', outcome: 'failure', route: key, fold: { key, windowMs: 10 * 60_000 } });
    expect(await eventsFor({ route: key })).toMatchObject([{ count: 7 }]);
  });

  it('does not fail the request when the event cannot be written', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // Anything that goes wrong while recording stays inside the recorder; the caller never hears about it.
    const broken = Object.defineProperty({}, 'reason', { enumerable: true, get() { throw new Error('unreadable'); } });
    await expect(recordSecurityEvent({ type: 'auth.login.success', outcome: 'success', detail: broken })).resolves.toBeUndefined();
    expect(String(warn.mock.calls[0][0])).toContain('security_event_write_failed');
  });
});

describe('sign-in is recorded', () => {
  it('records a wrong password against the account and address, and a right one as a sign-in with its session context', async () => {
    const user = await account();
    const address = nextAddress();
    expect((await signIn(user.email, 'wrong password', address)).status).toBe(401);
    expect((await signIn(user.email, PASSWORD, address)).status).toBe(200);
    const events = await eventsFor({ userId: user.id });
    expect(events.map((event) => [event.type, event.outcome])).toEqual([['auth.login.failed', 'failure'], ['auth.login.success', 'success']]);
    expect(events[0]).toMatchObject({ accountRef: accountRefFor(user.email), ipRef: ipRefFor(address), device: 'Chrome · Windows' });
    const session = await prisma.userSession.findFirstOrThrow({ where: { userId: user.id } });
    expect(session).toMatchObject({ ipRef: ipRefFor(address), device: 'Chrome · Windows' });
    expect(session.ipHint).toBe(`${address.split('.').slice(0, 3).join('.')}.x`);
  });

  it('records a failed sign-in for an address with no account, answering exactly as for a real one', async () => {
    const email = `${run}-ghost@example.test`;
    const response = await signIn(email, 'whatever', nextAddress());
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Invalid email or password.' });
    expect(await eventsFor({ accountRef: accountRefFor(email) })).toMatchObject([{ type: 'auth.login.failed', userId: null }]);
  });

  it('records a password reset asked for an address with no account', async () => {
    const email = `${run}-reset-ghost@example.test`;
    expect((await resetRequest(request('/api/auth/password-reset/request', { email }, nextAddress()))).status).toBe(404);
    expect(await eventsFor({ accountRef: accountRefFor(email) })).toMatchObject([{ type: 'auth.password.reset_unknown', outcome: 'failure' }]);
  });

  it('records requests answered 401 once per address and route, with a count', async () => {
    const address = nextAddress();
    for (let index = 0; index < 3; index++) {
      const value = new Request('http://localhost/api/admin/security/events', { headers: { 'x-real-ip': address } });
      scope.headers = value.headers;
      expect((await adminEvents(value)).status).toBe(401);
    }
    expect(await eventsFor({ ipRef: ipRefFor(address) })).toMatchObject([{ type: 'request.unauthorized', route: 'GET /api/admin/security/events', count: 3, severity: 'info' }]);
  });
});

describe('without a trusted address header', () => {
  it('still answers and records, with the address unknown', async () => {
    vi.stubEnv('AUTH_TRUSTED_IP_HEADER', '');
    const before = await prisma.securityEvent.count({ where: { type: 'request.unauthorized', ipRef: null } });
    const value = new Request('http://localhost/api/admin/security/events', { headers: { 'x-real-ip': '203.0.113.99' } });
    scope.headers = value.headers;
    expect((await adminEvents(value)).status).toBe(401);
    await flushSecurityEvents();
    // The header a caller could have typed is not used as the address.
    expect(await prisma.securityEvent.count({ where: { ipRef: ipRefFor('203.0.113.99') } })).toBe(0);
    expect(await prisma.securityEvent.count({ where: { type: 'request.unauthorized', ipRef: null } })).toBeGreaterThanOrEqual(before + 1);
    const user = await account();
    expect((await signIn(user.email, PASSWORD, '203.0.113.99')).status).toBe(200);
    expect((await prisma.userSession.findFirstOrThrow({ where: { userId: user.id } })).ipRef).toBeNull();
  });
});

describe('suspension and forced password reset', () => {
  const admin = { id: 'admin-test' };

  it('signs a suspended account out everywhere and refuses its sign-in, then restores it', async () => {
    const user = await account();
    await writeSession(user.id);
    const cookie = scope.jar.get('harbor_session') as Cookie;
    expect((await currentUser())?.id).toBe(user.id);

    await applyUserSecurityAction(admin, user.id, 'suspend', 'Automated abuse of voice calls');
    scope.jar.set('harbor_session', cookie);
    expect(await currentUser()).toBeNull();
    const refused = await signIn(user.email, PASSWORD, nextAddress());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'ACCOUNT_SUSPENDED' });
    // No other way of signing in starts a session either (email verification, Sign in with Apple).
    await expect(writeSession(user.id)).rejects.toThrow('ACCOUNT_SUSPENDED');
    // A wrong password still gets the ordinary answer: suspension is not revealed to a stranger.
    expect((await signIn(user.email, 'wrong', nextAddress())).status).toBe(401);

    await applyUserSecurityAction(admin, user.id, 'unsuspend', '');
    expect((await signIn(user.email, PASSWORD, nextAddress())).status).toBe(200);
    const audit = await prisma.healthAudit.findMany({ where: { targetId: user.id, action: { startsWith: 'ADMIN_SECURITY_' } }, orderBy: { createdAt: 'asc' } });
    expect(audit.map((row) => [row.action, row.actorId, row.detail])).toEqual([
      ['ADMIN_SECURITY_SUSPEND', 'admin-test', 'Automated abuse of voice calls'], ['ADMIN_SECURITY_UNSUSPEND', 'admin-test', 'No reason given'],
    ]);
    expect((await eventsFor({ userId: user.id, type: 'auth.login.suspended' })).length).toBe(1);
  });

  it('refuses to suspend an administrator or yourself', async () => {
    const adminUser = await account({ email: `${run}-admin@example.test` });
    await expect(applyUserSecurityAction(admin, adminUser.id, 'suspend', 'mistake')).rejects.toThrow('PROTECTED_ACCOUNT');
    const self = await account();
    await expect(applyUserSecurityAction({ id: self.id }, self.id, 'suspend', 'mistake')).rejects.toThrow('PROTECTED_ACCOUNT');
    await expect(applyUserSecurityAction(admin, 'missing-user', 'suspend', 'x')).rejects.toThrow('NOT_FOUND');
    expect((await prisma.user.findUniqueOrThrow({ where: { id: adminUser.id } })).suspendedAt).toBeNull();
  });

  it('requires a password reset: sessions end, sign-in is refused until the password is reset by code', async () => {
    const user = await account();
    await writeSession(user.id);
    await applyUserSecurityAction(admin, user.id, 'require_password_reset', 'Password seen in a breach');
    expect(await currentUser()).toBeNull();
    const refused = await signIn(user.email, PASSWORD, nextAddress());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'PASSWORD_RESET_REQUIRED' });

    await prisma.passwordResetToken.create({ data: { userId: user.id, codeHash: await bcrypt.hash('123456', 4), expiresAt: new Date(Date.now() + 60_000) } });
    await resetPassword({ email: user.email, code: '123456', password: 'a brand new password' });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).passwordResetRequiredAt).toBeNull();
    expect((await signIn(user.email, 'a brand new password', nextAddress())).status).toBe(200);
  });

  it('shows an administrator the account’s sessions and events without the session id', async () => {
    const user = await account();
    const address = nextAddress();
    await signIn(user.email, 'wrong', address);
    await signIn(user.email, PASSWORD, address);
    const sessionId = (await prisma.userSession.findFirstOrThrow({ where: { userId: user.id } })).id;
    const data = (await userSecurity(user.id))!;
    expect(data.user).toMatchObject({ id: user.id, email: user.email, suspendedAt: null, admin: false });
    expect(data.sessions).toHaveLength(1);
    expect(data.sessions[0]).toMatchObject({ device: 'Chrome · Windows', address: `${address.split('.').slice(0, 3).join('.')}.x` });
    expect(JSON.stringify(data)).not.toContain(sessionId);
    expect(data.last30Days).toMatchObject({ signIns: 1, failedSignIns: 1, addresses: 1 });
    expect(data.events.map((event) => event.label)).toEqual(['Signed in', 'Wrong email or password']);
    expect(await userSecurity('missing-user')).toBeNull();
  });
});

describe('the blocklist', () => {
  const options = (extra: object = {}) => ({ reason: 'Password guessing', expiresAt: null, adminId: 'admin-test', ...extra });

  it('refuses sign-in and signed-in requests from a blocked address until the block is removed', async () => {
    const user = await account();
    const address = nextAddress();
    expect((await signIn(user.email, PASSWORD, address)).status).toBe(200);
    expect((await currentUser())?.id).toBe(user.id);

    const block = await createBlock({ kind: 'ip', address }, options());
    expect(block).toMatchObject({ kind: 'ip', value: ipRefFor(address) });
    expect(block.value).not.toContain(address);
    expect(await currentUser()).toBeNull(); // The same cookie, now treated as signed out.
    const refused = await signIn(user.email, PASSWORD, address);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: 'ACCESS_BLOCKED' });
    // Everyone else is unaffected.
    expect((await signIn(user.email, PASSWORD, nextAddress())).status).toBe(200);
    expect((await eventsFor({ type: 'access.blocked', ipRef: ipRefFor(address) }))[0].count).toBeGreaterThanOrEqual(2);

    expect(await revokeBlock(block.id, 'admin-test')).toBe(true);
    expect(await revokeBlock(block.id, 'admin-test')).toBe(false);
    expect((await signIn(user.email, PASSWORD, address)).status).toBe(200);
    expect((await listBlocks()).find((row) => row.id === block.id)).toMatchObject({ active: false, label: `${address.split('.').slice(0, 3).join('.')}.x` });
  });

  it('lets a block expire by itself', async () => {
    const user = await account();
    const address = nextAddress();
    await createBlock({ kind: 'ip', address }, options({ expiresAt: new Date(Date.now() - 1000) }));
    expect((await signIn(user.email, PASSWORD, address)).status).toBe(200);
  });

  it('refuses sign-up from a blocked email domain', async () => {
    vi.stubEnv('TURNSTILE_SECRET_KEY', '');
    const domain = `${run}.blocked.test`;
    await createBlock({ kind: 'email_domain', domain: `@${domain.toUpperCase()}` }, options());
    const response = await register(request('/api/auth/register', { name: 'Bot', email: `someone@${domain}`, password: PASSWORD }, nextAddress()));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'ACCESS_BLOCKED' });
    expect(await prisma.user.count({ where: { email: `someone@${domain}` } })).toBe(0);
  });

  it('refuses to block the administrator’s own address and rejects nonsense', async () => {
    const address = nextAddress();
    await expect(createBlock({ kind: 'ip', address }, options({ actor: contextForAddress(address) }))).rejects.toThrow('OWN_ADDRESS');
    await expect(createBlock({ kind: 'ip', address: 'not an address' }, options())).rejects.toThrow('INVALID_BLOCK');
    await expect(createBlock({ kind: 'email_domain', domain: 'no-dot' }, options())).rejects.toThrow('INVALID_BLOCK');
    await expect(createBlock({ kind: 'ip', ipRef: 'ip_short', ipHint: 'x' }, options())).rejects.toThrow('INVALID_BLOCK');
  });
});

describe('alerts', () => {
  it('raises one alert for repeated failed sign-ins on an account, and one for an address trying many accounts', async () => {
    await prisma.securityAlert.deleteMany({});
    const victim = await account();
    const address = nextAddress();
    for (let index = 0; index < 8; index++) await recordSecurityEvent({ type: 'auth.login.failed', outcome: 'failure', email: victim.email, userId: victim.id, context: contextForAddress(nextAddress()) });
    for (let index = 0; index < 5; index++) await recordSecurityEvent({ type: 'auth.login.failed', outcome: 'failure', email: `${run}-spray-${index}@example.test`, context: contextForAddress(address) });
    const sent: string[] = [];
    vi.stubEnv('SENDGRID_API_KEY', 'SG.test');
    vi.stubEnv('EMAIL_FROM_ADDRESS', 'security@nexdo.test');
    vi.stubEnv('SECURITY_ALERT_EMAILS', 'owner@nexdo.test');
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => { sent.push(String(init.body)); return new Response(null, { status: 202 }); }));

    expect(await evaluateSecurityAlerts()).toEqual({ created: 2 });
    const alerts = await prisma.securityAlert.findMany({ orderBy: { rule: 'asc' } });
    expect(alerts.map((alert) => [alert.rule, alert.severity, alert.status])).toEqual([['account_bruteforce', 'high', 'OPEN'], ['password_spray', 'high', 'OPEN']]);
    expect(JSON.parse(alerts[0].detail)).toMatchObject({ failures: 8, userId: victim.id });
    expect(JSON.parse(alerts[1].detail)).toMatchObject({ accounts: 5, ipRef: ipRefFor(address) });
    expect(alerts.every((alert) => alert.emailedAt)).toBe(true);
    // One email listing both, to the configured recipient, holding no email address of the accounts involved.
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0]).personalizations[0].to[0].email).toBe('owner@nexdo.test');
    expect(sent[0]).toContain('8 failed sign-ins on one account');
    expect(sent[0]).not.toContain(victim.email);
    // The same burst does not alert twice.
    expect(await evaluateSecurityAlerts()).toEqual({ created: 0 });
    expect(sent).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it('flags an admin sign-in from a new device or address, but not the first one on record', async () => {
    await prisma.securityAlert.deleteMany({});
    const adminUser = await account();
    const known = contextForAddress(nextAddress(), CHROME);
    await prisma.securityEvent.create({ data: { type: 'admin.login.success', outcome: 'success', userId: adminUser.id, createdAt: new Date(Date.now() - 3 * 86_400_000), ...known } });
    await recordSecurityEvent({ type: 'admin.login.success', outcome: 'success', userId: adminUser.id, context: known });
    const raised = () => prisma.securityAlert.findMany({ where: { rule: 'admin_new_device' } });
    await evaluateSecurityAlerts();
    expect(await raised()).toEqual([]);
    await recordSecurityEvent({ type: 'admin.login.success', outcome: 'success', userId: adminUser.id, context: contextForAddress(nextAddress(), 'curl/8.5') });
    const firstTimer = await account();
    await recordSecurityEvent({ type: 'admin.login.success', outcome: 'success', userId: firstTimer.id, context: contextForAddress(nextAddress(), CHROME) });
    await evaluateSecurityAlerts();
    const alerts = await raised();
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: 'high', status: 'OPEN' });
    expect(JSON.parse(alerts[0].detail)).toMatchObject({ userId: adminUser.id, device: 'Script' });
  });

  it('reads who to email and how long to keep events from the environment', () => {
    expect(securityAlertRecipients({ NEXDO_ADMIN_EMAILS: 'ignored@x.test', SECURITY_ALERT_EMAILS: ' A@x.test, a@x.test ,bad ' })).toEqual(['a@x.test']);
    expect(securityAlertRecipients({ SECURITY_ALERT_EMAILS: 'OFF' })).toEqual([]);
    expect(securityAlertRecipients({})).toEqual([`${run}-admin@example.test`]); // Falls back to the administrators.
    expect(securityRetentionDays({})).toBe(90);
    expect(securityRetentionDays({ SECURITY_EVENT_RETENTION_DAYS: '1' })).toBe(7);
    expect(securityRetentionDays({ SECURITY_EVENT_RETENTION_DAYS: '5000' })).toBe(730);
  });
});

describe('what the admin pages read', () => {
  it('summarises the last 24 hours against the week before and lists the worst addresses and accounts', async () => {
    const user = await account();
    const address = nextAddress();
    for (let index = 0; index < 3; index++) await signIn(user.email, 'wrong', address);
    const overview = await securityOverview();
    const failed = overview.tiles.find((tile) => tile.key === 'failedSignIns')!;
    expect(failed.last24h).toBeGreaterThanOrEqual(3);
    expect(overview.tiles.map((tile) => tile.key)).toEqual(['failedSignIns', 'signIns', 'signUps', 'refused', 'unauthorized', 'cspViolations', 'adminSignIns', 'adminFailures']);
    expect(overview.watch.addressesByFailedSignIns.find((row) => row.ipRef === ipRefFor(address))).toMatchObject({ failures: 3, accounts: 1 });
    expect(overview.watch.accountsByFailedSignIns.find((row) => row.user?.id === user.id)).toMatchObject({ failures: 3, addresses: 1 });
  });

  it('filters the event feed by account, address and type, and pages through it', async () => {
    const user = await account();
    const address = nextAddress();
    await signIn(user.email, 'wrong', address);
    await signIn(user.email, PASSWORD, address);
    expect((await listSecurityEvents({ userId: user.id })).events.map((event) => event.type)).toEqual(['auth.login.success', 'auth.login.failed']);
    expect((await listSecurityEvents({ ipRef: ipRefFor(address), type: 'auth.login.failed' })).events).toHaveLength(1);
    expect((await listSecurityEvents({ userId: user.id, type: 'admin.' })).events).toEqual([]);
    expect((await listSecurityEvents({ userId: user.id, outcome: 'success' })).events[0]).toMatchObject({ label: 'Signed in', address: `${address.split('.').slice(0, 3).join('.')}.x`, user: { id: user.id } });
    for (let index = 0; index < 55; index++) await recordSecurityEvent({ type: 'auth.login.failed', outcome: 'failure', userId: user.id });
    const first = await listSecurityEvents({ userId: user.id });
    expect(first.events).toHaveLength(50);
    const second = await listSecurityEvents({ userId: user.id, cursor: first.nextCursor! });
    expect(second.events).toHaveLength(7);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.events, ...second.events].map((event) => event.id)).size).toBe(57);
  });

  it('lists the admin audit trail newest first with hashed targets shortened', async () => {
    const user = await account();
    await applyUserSecurityAction({ id: 'admin-test' }, user.id, 'revoke_sessions', 'Lost phone');
    await prisma.healthAudit.create({ data: { actorId: 'anonymous', action: 'ADMIN_SECURITY_TEST', targetId: `ip:${'a'.repeat(64)}`, detail: 'x' } });
    const { entries } = await listAdminAudit();
    expect(entries[0]).toMatchObject({ action: 'ADMIN_SECURITY_TEST', actor: 'Not signed in', target: 'ip:aaaaaaaa…' });
    expect(entries.find((entry) => entry.targetUserId === user.id)).toMatchObject({ action: 'ADMIN_SECURITY_REVOKE_SESSIONS', detail: 'Lost phone', target: `Sam Carter (${user.email})` });
  });

  it('ranks accounts by AI spend and flags the outlier', async () => {
    const heavy = await account();
    const light = [await account(), await account(), await account()];
    await prisma.aiApiReceipt.create({ data: { userId: heavy.id, operation: 'responses', feature: 'Ask AI', status: 200, costUsd: 9.5 } });
    for (const user of light) await prisma.aiApiReceipt.create({ data: { userId: user.id, operation: 'responses', feature: 'Ask AI', status: 200, costUsd: 0.2 } });
    for (let index = 0; index < 5; index++) await prisma.passwordResetToken.create({ data: { userId: heavy.id, codeHash: 'x', expiresAt: new Date() } });
    const usage = await securityUsage();
    expect(usage.aiSpendToday[0]).toMatchObject({ user: { id: heavy.id }, value: 9.5, calls: 1, flagged: true });
    expect(usage.aiSpendToday.find((row) => row.user.id === light[0].id)).toMatchObject({ value: 0.2, flagged: false });
    expect(usage.emailCodesLastDay.find((row) => row.user.id === heavy.id)).toMatchObject({ value: 5, flagged: true });
    await prisma.securityAlert.deleteMany({});
    await evaluateSecurityAlerts();
    expect(await prisma.securityAlert.findFirst({ where: { rule: 'ai_cost_spike' } })).toMatchObject({ summary: 'One account has used $9.50 of AI today' });
    await prisma.aiApiReceipt.deleteMany({ where: { userId: { in: [heavy.id, ...light.map((user) => user.id)] } } });
  });
});

describe('browser reports and refused cross-site writes', () => {
  const legacy = { 'csp-report': { 'document-uri': 'https://app.nexdoapp.com/tasks?token=secret', 'violated-directive': "script-src-elem 'self'", 'effective-directive': 'script-src-elem', 'blocked-uri': 'https://evil.example/x.js?steal=1', disposition: 'enforce' } };

  it('keeps only the directive, the blocked origin and path, and the page path', () => {
    expect(parseCspReport(JSON.stringify(legacy))).toEqual({ directive: 'script-src-elem', blocked: 'https://evil.example/x.js', page: 'https://app.nexdoapp.com/tasks', reportOnly: false });
    expect(parseCspReport(JSON.stringify([{ type: 'deprecation', body: {} }, { type: 'csp-violation', body: { effectiveDirective: 'img-src', blockedURL: 'inline', documentURL: 'https://app.nexdoapp.com/', disposition: 'report' } }])))
      .toEqual({ directive: 'img-src', blocked: 'inline', page: 'https://app.nexdoapp.com/', reportOnly: true });
    for (const bad of ['', 'not json', '[]', '{}', JSON.stringify({ 'csp-report': { 'blocked-uri': 'x' } }), 'x'.repeat(20_000)]) expect(parseCspReport(bad)).toBeNull();
  });

  it('accepts a report without sign-in, stores one folded row and stops a flood from one address', async () => {
    const address = nextAddress();
    const send = () => cspReport(new Request('http://localhost/api/security/csp-report', { method: 'POST', headers: { 'content-type': 'application/csp-report', 'x-real-ip': address }, body: JSON.stringify(legacy) }));
    for (let index = 0; index < 40; index++) expect((await send()).status).toBe(204);
    const rows = await eventsFor({ type: 'csp.violation', ipRef: ipRefFor(address) });
    expect(rows).toHaveLength(1);
    expect(rows[0].count).toBe(30); // The 31st report onwards is dropped.
    expect(rows[0].route).toBe('https://app.nexdoapp.com/tasks');
    expect(JSON.stringify(rows[0])).not.toContain('secret');
    expect(JSON.parse(rows[0].detail!)).toMatchObject({ app: 'web', directive: 'script-src-elem', blocked: 'https://evil.example/x.js' });
  });

  it('records a refused cross-site write only when the middleware reports it', async () => {
    const address = nextAddress();
    const report = { reason: 'origin:https://evil.example', path: '/api/account', method: 'DELETE', address, userAgent: CHROME };
    const send = (authorization?: string, body: object = report) => crossSiteReport(new Request('http://127.0.0.1/api/internal/security/cross-site-report', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorization ? { authorization } : {}) }, body: JSON.stringify(body) }));
    // Anyone else is turned away and nothing is written.
    expect((await send()).status).toBe(401);
    expect((await send(`Bearer ${'0'.repeat(64)}`)).status).toBe(401);
    expect((await send(`Bearer ${await crossSiteReportToken('some other secret value')}`)).status).toBe(401);
    expect(await eventsFor({ type: 'request.cross_site_blocked', ipRef: ipRefFor(address) })).toEqual([]);
    const token = await crossSiteReportToken(process.env.HARBOR_SESSION_SECRET);
    expect((await send(`Bearer ${token}`, { reason: 'x' })).status).toBe(400);
    expect((await send(`Bearer ${token}`)).status).toBe(204);
    expect((await send(`Bearer ${token}`)).status).toBe(204);
    expect(await eventsFor({ type: 'request.cross_site_blocked', ipRef: ipRefFor(address) })).toMatchObject([{ outcome: 'blocked', count: 2, route: 'DELETE /api/account', device: 'Chrome · Windows', detail: JSON.stringify({ reason: 'origin:https://evil.example' }) }]);
  });
});
