import bcrypt from 'bcryptjs';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
// The admin frontend parses every backend response with these schemas. Validate the real handlers against them.
import { adminCodeRequestSchema, adminMeSchema, adminSessionSchema } from '../../../../admin/src/contract/session';
import { adminSnapshotSchema } from '../../../../admin/src/contract/snapshot';
import { voiceTokensSchema } from '../../../../admin/src/contract/voice-tokens';
import { adminUserDashboardSchema } from '../../../../admin/src/contract/user-dashboard';
import { engagementResultSchema } from '../../../../admin/src/contract/engagement';
import { healthSchema, okSchema } from '../../../../admin/src/contract/health';
import { adminAnswerSchema } from '../../../../admin/src/contract/insights';
import { securityAlertsSchema, securityAuditSchema, securityBlocksSchema, securityEventsSchema, securityOverviewSchema, securityUsageSchema, userSecuritySchema } from '../../../../admin/src/contract/security';
import { POST as sessionPOST } from './session/route';
import { GET as meGET } from './me/route';
import { GET as snapshotGET } from './snapshot/route';
import { GET as voiceTokensGET } from './voice-tokens/route';
import { GET as userGET } from './users/[userId]/route';
import { GET as engagementGET } from './engagement/route';
import { GET as healthGET, POST as healthPOST } from './health/route';
import { POST as insightsPOST } from './insights/route';
import { GET as securityOverviewGET } from './security/overview/route';
import { GET as securityEventsGET } from './security/events/route';
import { GET as securityUserGET, POST as securityUserPOST } from './security/users/[userId]/route';
import { GET as securityBlocksGET, POST as securityBlocksPOST } from './security/blocks/route';
import { GET as securityAlertsGET, POST as securityAlertsPOST } from './security/alerts/route';
import { GET as securityAuditGET } from './security/audit/route';
import { GET as securityUsageGET } from './security/usage/route';
import { POST as securityCspPOST } from './security/csp-report/route';
import { evaluateSecurityAlerts } from '@/server/security/alerts';
import { recordSecurityEvent } from '@/server/security/events';
import { contextForAddress } from '@/server/security/refs';

const mocks = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => mocks.headers }));

const secret = randomBytes(24).toString('hex');
const traceId = randomBytes(16).toString('hex');
const keys = ['NEXDO_ADMIN_EMAILS', 'ADMIN_API_SECRETS', 'NEXDO_HEALTH_OPERATOR_IDS', 'OPENAI_API_KEY', 'NEXDO_HEALTH_ENABLED', 'GA4_PROPERTY_ID', 'GA4_SERVICE_ACCOUNT_JSON', 'GA4_STREAM_ID', 'SENDGRID_API_KEY', 'EMAIL_FROM_ADDRESS', 'NEXDO_ADMIN_FROM_EMAIL'];
let emailedText = '';
const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const ids: string[] = [];
let token = '';
let userId = '';

function request(path: string, init: { method?: string; body?: object; bearer?: boolean } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'X-Admin-Client': secret, 'X-Admin-Client-IP': '192.0.2.10' };
  if (init.bearer !== false) headers.Authorization = `Bearer ${token}`;
  const value = new Request(`http://backend.test${path}`, { method: init.method ?? 'GET', headers, body: init.body ? JSON.stringify(init.body) : undefined });
  mocks.headers = value.headers;
  return value;
}
// Structural type on purpose: the schemas come from admin/'s own zod install, and asking tsc to relate two
// zod versions' generic types exhausts its memory.
type Parser = { safeParse(value: unknown): { success: true } | { success: false; error: { issues: unknown[] } } };
async function contract(response: Response, schema: Parser) {
  expect(response.status).toBe(200);
  const body = await response.json();
  const parsed = schema.safeParse(body);
  expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
  return body;
}
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const range = () => `from=${day(-6)}&to=${day(0)}`;

// Google and OpenAI are the only outbound calls; answer them with realistic payloads.
function report(metrics: string[], dimension?: string) {
  return {
    metricHeaders: metrics.map((name) => ({ name })),
    dimensionHeaders: dimension ? [{ name: dimension }] : [],
    rows: [{ dimensionValues: dimension ? [{ value: dimension === 'date' ? day(0).replaceAll('-', '') : `${dimension}-a` }] : [], metricValues: metrics.map((_, index) => ({ value: String(index + 1) })) }],
    metadata: { timeZone: 'America/Los_Angeles' },
  };
}
const outbound = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url === 'https://api.sendgrid.com/v3/mail/send') { emailedText = JSON.parse(String(init?.body)).content[0].value; return new Response(null, { status: 202 }); }
  if (url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'test-access-token', expires_in: 3600 });
  if (url.includes('analyticsdata.googleapis.com')) return Response.json({ reports: [
    report(['activeUsers', 'newUsers', 'sessions', 'engagedSessions', 'engagementRate', 'userEngagementDuration', 'screenPageViews', 'eventCount']),
    report(['activeUsers', 'sessions'], 'date'), report(['eventCount', 'totalUsers'], 'eventName'),
    report(['screenPageViews', 'activeUsers'], 'unifiedScreenClass'), report(['activeUsers', 'sessions'], 'appVersion'),
  ] });
  if (url.startsWith('https://api.openai.com/')) return Response.json({ output_text: JSON.stringify({ answer: 'Voice usage rose.', chart: { type: 'bar', title: 'Voice minutes', xLabel: 'Day', yLabel: 'Minutes', series: [{ name: 'Voice', color: '#287ff5', data: [{ label: 'Sep 20', value: 2 }] }] } }) });
  throw new Error(`Unexpected outbound request in contract test: ${url}`);
});

beforeAll(async () => {
  const email = `admin-contract-${crypto.randomUUID()}@nexdo.test`;
  const user = await prisma.user.create({ data: { email, name: 'Contract Admin', passwordHash: await bcrypt.hash('valid-test-password', 4), emailVerifiedAt: new Date() } });
  ids.push(user.id); userId = user.id;
  const receipt = { id: `resp_${randomBytes(6).toString('hex')}`, source: 'response', model: 'gpt-realtime-2.1', inputTokens: 100, outputTokens: 50, totalTokens: 150, breakdown: { textInput: 60, audioInput: 40, textOutput: 30, audioOutput: 20, cachedText: 10, cachedAudio: 0 } };
  await prisma.userMemory.createMany({ data: [
    { userId, key: 'billing:plan', value: 'PRO', kind: 'preference' },
    { userId, key: 'profile:city', value: 'Chennai', kind: 'profile' },
    { userId, key: 'voice-usage:contract', value: '180', kind: 'voice_usage', source: 'ios-realtime' },
    { userId, key: `voice-token:response:${receipt.id}`, value: JSON.stringify(receipt), kind: 'voice_tokens', source: 'ios-realtime' },
  ] });
  await prisma.assistantAction.create({ data: { userId, intent: 'add_task', payloadJson: '{}', executed: true } });
  await prisma.task.create({ data: { userId, title: 'Contract task' } });
  await prisma.voiceSession.create({ data: { userId, status: 'completed' } });
  await prisma.healthEvent.createMany({ data: [200, 404].map((status) => ({ kind: 'api', service: 'API', operation: 'GET /api/contract-fixture', feature: 'Other', traceId, status, durationMs: 12 })) });

  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  Object.assign(process.env, {
    NEXDO_ADMIN_EMAILS: email, ADMIN_API_SECRETS: secret, NEXDO_HEALTH_OPERATOR_IDS: userId, OPENAI_API_KEY: 'test-openai-key', SENDGRID_API_KEY: 'test-sendgrid-key', EMAIL_FROM_ADDRESS: 'hello@nexdo.test',
    GA4_PROPERTY_ID: '555023551', GA4_SERVICE_ACCOUNT_JSON: JSON.stringify({ type: 'service_account', client_email: 'reports@nexdo-test.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }),
  });
  delete process.env.NEXDO_HEALTH_ENABLED; delete process.env.GA4_STREAM_ID; delete process.env.NEXDO_ADMIN_FROM_EMAIL;
  vi.stubGlobal('fetch', outbound);
});
afterAll(async () => {
  vi.unstubAllGlobals();
  for (const key of keys) { if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key]; }
  await prisma.healthEvent.deleteMany({ where: { traceId } });
  await prisma.securityEvent.deleteMany({});
  await prisma.securityAlert.deleteMany({});
  await prisma.securityBlock.deleteMany({});
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
  await prisma.$disconnect();
});

describe('backend responses satisfy the admin frontend contract', () => {
  it('session and me', async () => {
    const email = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).email;
    await contract(await sessionPOST(request('/api/admin/session', { method: 'POST', bearer: false, body: { action: 'request', email } })), adminCodeRequestSchema);
    const code = await vi.waitFor(() => { const found = emailedText.match(/Your code is (\d{6})\./); if (!found) throw new Error('No email yet'); return found[1]; });
    const session = await contract(await sessionPOST(request('/api/admin/session', { method: 'POST', bearer: false, body: { action: 'verify', email, code } })), adminSessionSchema);
    token = session.token;
    request('/api/admin/me');
    await contract(await meGET(), adminMeSchema);
  });

  it('snapshot for a range and for a day count', async () => {
    const snapshot = await contract(await snapshotGET(request(`/api/admin/snapshot?${range()}`)), adminSnapshotSchema);
    expect(snapshot.users.find((row: { id: string }) => row.id === userId)).toMatchObject({ plan: 'PRO', city: 'Chennai', aiActions: 1 });
    expect(snapshot.voiceRecords.length).toBeGreaterThan(0);
    expect(snapshot.actionRecords.length).toBeGreaterThan(0);
    await contract(await snapshotGET(request('/api/admin/snapshot?days=30')), adminSnapshotSchema);
  });

  it('voice tokens', async () => {
    const rows = await contract(await voiceTokensGET(request(`/api/admin/voice-tokens?${range()}`)), voiceTokensSchema);
    expect(rows.find((row: { userId: string }) => row.userId === userId)).toMatchObject({ totalTokens: 150, pricedRecords: 1 });
  });

  it('user dashboard', async () => {
    const dashboard = await contract(await userGET(request(`/api/admin/users/${userId}`), { params: Promise.resolve({ userId }) }), adminUserDashboardSchema);
    expect(dashboard.recentActivity.length).toBeGreaterThan(0);
    expect(dashboard.aiBreakdown.length).toBeGreaterThan(0);
  });

  it('engagement when connected and when not configured', async () => {
    const connected = await contract(await engagementGET(request(`/api/admin/engagement?${range()}`)), engagementResultSchema);
    expect(connected).toMatchObject({ status: 'connected', data: { propertyId: '555023551', summary: { activeUsers: 1 } } });
    delete process.env.GA4_PROPERTY_ID;
    expect(await contract(await engagementGET(request(`/api/admin/engagement?${range()}`)), engagementResultSchema)).toMatchObject({ status: 'not_configured' });
  });

  it('System Health read and operator action', async () => {
    const health = await contract(await healthGET(request('/api/admin/health?range=1H')), healthSchema);
    expect(health.endpoints.some((row: { name: string }) => row.name === 'GET /api/contract-fixture')).toBe(true);
    expect(health.failures.length).toBeGreaterThan(0);
    expect(health.audit.length).toBeGreaterThan(0);
    await contract(await healthPOST(request('/api/admin/health', { method: 'POST', body: { type: 'rule', id: 'api-errors', threshold: 5, minimumSamples: 20, enabled: true } })), okSchema);
  });

  it('Ask Nexdo insights', async () => {
    const answer = await contract(await insightsPOST(request('/api/admin/insights', { method: 'POST', body: { question: 'How is voice usage changing?', days: 7, from: day(-6), to: day(0) } })), adminAnswerSchema);
    expect(answer.chart.series[0].data).toHaveLength(1);
  });

  it('Security: every read, and each action answered as the frontend expects', async () => {
    const customer = await prisma.user.create({ data: { email: `security-contract-${crypto.randomUUID()}@nexdo.test`, name: 'Contract Customer', passwordHash: 'x', emailVerifiedAt: new Date() } });
    ids.push(customer.id);
    const attacker = contextForAddress('198.51.100.200', 'curl/8.5');
    for (let index = 0; index < 8; index++) await recordSecurityEvent({ type: 'auth.login.failed', outcome: 'failure', email: customer.email, userId: customer.id, context: attacker });
    await prisma.aiApiReceipt.create({ data: { userId: customer.id, operation: 'responses', feature: 'Ask AI', status: 200, costUsd: 1.25 } });
    await evaluateSecurityAlerts();
    const post = (path: string, body: object) => request(path, { method: 'POST', body });
    const params = { params: Promise.resolve({ userId: customer.id }) };

    const overview = await contract(await securityOverviewGET(), securityOverviewSchema);
    expect(overview.tiles.find((tile: { key: string }) => tile.key === 'failedSignIns').last24h).toBeGreaterThanOrEqual(8);
    // The sign-in at the top of this file was recorded with the address the admin frontend forwarded.
    expect(overview.tiles.find((tile: { key: string }) => tile.key === 'adminSignIns').last24h).toBeGreaterThanOrEqual(1);
    expect(overview.watch.accountsByFailedSignIns[0]).toMatchObject({ failures: 8, user: { id: customer.id } });
    const alert = overview.alerts.find((row: { rule: string }) => row.rule === 'account_bruteforce');
    expect(alert).toMatchObject({ status: 'OPEN', severity: 'high', user: { id: customer.id } });

    const events = await contract(await securityEventsGET(request(`/api/admin/security/events?userId=${customer.id}&type=auth.&hours=24`)), securityEventsSchema);
    expect(events.events).toHaveLength(8);
    expect(events.events[0]).toMatchObject({ address: '198.51.100.x', device: 'Script', label: 'Wrong email or password' });
    const adminEvents = await contract(await securityEventsGET(request('/api/admin/security/events?type=admin.login.success')), securityEventsSchema);
    expect(adminEvents.events[0]).toMatchObject({ address: '192.0.2.x', user: { id: userId } });
    expect((await securityEventsGET(request('/api/admin/security/events?ipRef=nonsense'))).status).toBe(400);

    const one = await contract(await securityUserGET(request(`/api/admin/security/users/${customer.id}`), params), userSecuritySchema);
    expect(one).toMatchObject({ user: { id: customer.id, suspendedAt: null, admin: false }, last30Days: { failedSignIns: 8 } });
    expect((await securityUserPOST(post(`/api/admin/security/users/${customer.id}`, { action: 'suspend', reason: '' }), params)).status).toBe(400);
    await contract(await securityUserPOST(post(`/api/admin/security/users/${customer.id}`, { action: 'suspend', reason: 'Contract test' }), params), okSchema);
    expect((await contract(await securityUserGET(request(`/api/admin/security/users/${customer.id}`), params), userSecuritySchema)).user).toMatchObject({ suspendedReason: 'Contract test' });
    await contract(await securityUserPOST(post(`/api/admin/security/users/${customer.id}`, { action: 'unsuspend', reason: '' }), params), okSchema);
    // An administrator cannot be suspended, by themselves or by another administrator.
    expect((await securityUserPOST(post(`/api/admin/security/users/${userId}`, { action: 'suspend', reason: 'Lockout attempt' }), { params: Promise.resolve({ userId }) })).status).toBe(409);

    // The administrator's own address (forwarded by the admin frontend) cannot be blocked.
    expect((await securityBlocksPOST(post('/api/admin/security/blocks', { action: 'block_address', address: '192.0.2.10', reason: 'Lockout attempt', hours: 1 }))).status).toBe(409);
    await contract(await securityBlocksPOST(post('/api/admin/security/blocks', { action: 'block_recorded_address', ipRef: events.events[0].ipRef, address: events.events[0].address, reason: 'Password guessing', hours: 24 })), okSchema);
    await contract(await securityBlocksPOST(post('/api/admin/security/blocks', { action: 'block_email_domain', domain: 'spam-contract.test', reason: 'Fake sign-ups', hours: 0 })), okSchema);
    request('/api/admin/security/blocks');
    const { blocks } = await contract(await securityBlocksGET(), securityBlocksSchema);
    expect(blocks.map((block: { kind: string; label: string; active: boolean; createdBy: string }) => [block.kind, block.label, block.active, block.createdBy]).sort()).toEqual([['email_domain', 'spam-contract.test', true, 'Contract Admin'], ['ip', '198.51.100.x', true, 'Contract Admin']]);
    await contract(await securityBlocksPOST(post('/api/admin/security/blocks', { action: 'unblock', id: blocks[0].id })), okSchema);
    expect((await securityBlocksPOST(post('/api/admin/security/blocks', { action: 'unblock', id: blocks[0].id }))).status).toBe(404);

    await contract(await securityAlertsPOST(post('/api/admin/security/alerts', { id: alert.id, action: 'acknowledge' })), okSchema);
    const alerts = await contract(await securityAlertsGET(request('/api/admin/security/alerts')), securityAlertsSchema);
    expect(alerts.alerts.find((row: { id: string }) => row.id === alert.id)).toMatchObject({ status: 'ACKNOWLEDGED', handledBy: 'Contract Admin' });
    expect(alerts.rules.length).toBeGreaterThan(5);
    await contract(await securityAlertsPOST(post('/api/admin/security/alerts', { id: alert.id, action: 'resolve' })), okSchema);
    expect((await securityAlertsPOST(post('/api/admin/security/alerts', { id: alert.id, action: 'resolve' }))).status).toBe(404);

    const audit = await contract(await securityAuditGET(request('/api/admin/security/audit')), securityAuditSchema);
    const actions = audit.entries.map((entry: { action: string }) => entry.action);
    for (const action of ['ADMIN_SECURITY_SUSPEND', 'ADMIN_SECURITY_UNSUSPEND', 'ADMIN_SECURITY_BLOCK', 'ADMIN_SECURITY_UNBLOCK', 'ADMIN_SECURITY_ALERT_RESOLVED', 'ADMIN_VIEW_USER_SECURITY', 'ADMIN_LOGIN']) expect(actions).toContain(action);
    expect(audit.entries.find((entry: { action: string }) => entry.action === 'ADMIN_SECURITY_SUSPEND')).toMatchObject({ actor: 'Contract Admin', detail: 'Contract test', targetUserId: customer.id });

    request('/api/admin/security/usage');
    const usage = await contract(await securityUsageGET(), securityUsageSchema);
    expect(usage.aiSpendToday.find((row: { user: { id: string } }) => row.user.id === customer.id)).toMatchObject({ value: 1.25, calls: 1 });

    // Policy reports from the admin pages need the client secret but no admin session.
    const report = (headers: Record<string, string>) => securityCspPOST(new Request('http://backend.test/api/admin/security/csp-report', { method: 'POST', headers, body: JSON.stringify({ 'csp-report': { 'effective-directive': 'img-src', 'blocked-uri': 'https://evil.example/pixel.gif', 'document-uri': 'https://admin.nexdo.test/login' } }) }));
    expect((await report({})).status).toBe(401);
    expect((await report({ 'X-Admin-Client': secret, 'X-Admin-Client-IP': '203.0.113.50' })).status).toBe(204);
    const csp = await contract(await securityEventsGET(request('/api/admin/security/events?type=csp.violation')), securityEventsSchema);
    expect(csp.events[0]).toMatchObject({ route: 'https://admin.nexdo.test/login', address: '203.0.113.x', detail: { app: 'admin', directive: 'img-src', blocked: 'https://evil.example/pixel.gif' } });

    // Without a session every endpoint answers 401.
    request('/api/admin/security/overview', { bearer: false });
    for (const response of [await securityOverviewGET(), await securityUsageGET(), await securityBlocksGET(), await securityEventsGET(request('/api/admin/security/events', { bearer: false })),
      await securityBlocksPOST(request('/api/admin/security/blocks', { method: 'POST', bearer: false, body: { action: 'unblock', id: blocks[0].id } })),
      await securityUserPOST(request(`/api/admin/security/users/${customer.id}`, { method: 'POST', bearer: false, body: { action: 'suspend', reason: 'No session' } }), params)]) expect(response.status).toBe(401);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: customer.id } })).suspendedAt).toBeNull();
  });
});
