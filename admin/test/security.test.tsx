// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ cookie: undefined as string | undefined, headers: new Headers(), refresh: vi.fn(), revalidate: vi.fn() }));
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: (name: string) => (name === '__Host-nexdo_admin' && mocks.cookie ? { value: mocks.cookie } : undefined) }),
  headers: async () => mocks.headers,
}));
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidate }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mocks.refresh }), redirect: vi.fn(), notFound: vi.fn() }));
vi.mock('@/server/admin-data', () => ({ adminData: vi.fn() }));

import { POST as cspReport } from '@/app/api/csp-report/route';
import SecurityOverviewPage from '@/app/(portal)/security/page';
import SecurityEventsPage from '@/app/(portal)/security/events/page';
import SecurityBlocklistPage from '@/app/(portal)/security/blocklist/page';
import { addBlock, blockRecordedAddress, changeUserSecurity, handleAlert, removeBlock } from '@/app/(portal)/security/actions';
import { UserSecurityPanel } from '@/components/admin/security/user-security-panel';
import { contentSecurityPolicy } from '@/lib/csp';
import { unusual } from '@/lib/security';
import { securityEventsSchema, securityOverviewSchema, userSecuritySchema, type SecurityEvent, type SecurityOverview, type UserSecurity } from '@/contract/security';
import { adminData } from '@/server/admin-data';
import { clientIpFromHeaders } from '@/server/request';
import { CSP_REPORTS_PER_IP, resetCspReportLimit } from '@/server/report-limit';

const TOKEN = 'a'.repeat(64);
const SECRET = 'test-admin-client-secret-0123456789abcdef';
const IP_REF = `ip_${'b'.repeat(32)}`;
const ACCOUNT_REF = `acct_${'c'.repeat(32)}`;
const backend = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const call = (index: number) => {
  const [url, init] = backend.mock.calls[index];
  return { url, method: init.method, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined, raw: init.body };
};

const event = (extra: Partial<SecurityEvent> = {}): SecurityEvent => ({
  id: 'cmevent0000000001', at: '2026-12-14T09:30:00.000Z', firstAt: '2026-12-14T09:30:00.000Z', type: 'auth.login.failed', label: 'Wrong email or password',
  outcome: 'failure', severity: 'warn', count: 1, user: { id: 'user-1', name: 'Sam Carter', email: 'sam@example.test' }, accountRef: ACCOUNT_REF,
  ipRef: IP_REF, address: '203.0.113.x', device: 'Chrome · Windows', route: null, detail: {}, ...extra,
});
const overview = (): SecurityOverview => ({
  generatedAt: '2026-12-14T10:00:00.000Z',
  tiles: [
    { key: 'failedSignIns', label: 'Failed sign-ins', last24h: 42, dailyAverage7d: 3.4 }, { key: 'signIns', label: 'Successful sign-ins', last24h: 500, dailyAverage7d: 90 },
    { key: 'signUps', label: 'New accounts', last24h: 4, dailyAverage7d: 5 }, { key: 'refused', label: 'Requests refused', last24h: 2, dailyAverage7d: 0 },
    { key: 'unauthorized', label: 'Requests without a session', last24h: 0, dailyAverage7d: 0 }, { key: 'cspViolations', label: 'CSP violations', last24h: 0, dailyAverage7d: 0 },
    { key: 'adminSignIns', label: 'Admin sign-ins', last24h: 1, dailyAverage7d: 1 }, { key: 'adminFailures', label: 'Admin sign-in failures', last24h: 0, dailyAverage7d: 0 },
  ],
  alerts: [{ id: 'cmalert0000000001', createdAt: '2026-12-14T09:45:00.000Z', rule: 'password_spray', ruleLabel: 'One address trying many accounts', severity: 'high',
    summary: 'Address 203.0.113.x failed to sign in to 6 different accounts in 15 minutes', status: 'OPEN', user: null, ipRef: IP_REF, address: '203.0.113.x', accountRef: null, handledBy: null, handledAt: null, emailed: true }],
  watch: {
    addressesByFailedSignIns: [{ ipRef: IP_REF, address: '203.0.113.x', failures: 30, accounts: 6 }],
    accountsByFailedSignIns: [{ accountRef: ACCOUNT_REF, failures: 12, addresses: 2, user: { id: 'user-1', name: 'Sam Carter', email: 'sam@example.test' } }, { accountRef: `acct_${'d'.repeat(32)}`, failures: 4, addresses: 1, user: null }],
    addressesWithManyAccounts: [],
  },
});
const userSecurity = (extra: Partial<UserSecurity['user']> = {}): UserSecurity => ({
  user: { id: 'user-1', name: 'Sam Carter', email: 'sam@example.test', createdAt: '2026-01-01T00:00:00.000Z', verified: true, admin: false, suspendedAt: null, suspendedReason: null, passwordResetRequiredAt: null, signedOutEverywhereAt: null, ...extra },
  sessions: [{ key: 'abc123abc123', startedAt: '2026-12-13T08:00:00.000Z', lastSeenAt: '2026-12-14T09:00:00.000Z', expiresAt: '2026-12-27T08:00:00.000Z', address: '203.0.113.x', device: 'Safari · iPhone' }],
  last30Days: { signIns: 7, failedSignIns: 12, refused: 1, addresses: 3 },
  events: [event()],
});

beforeEach(() => {
  backend.mockReset(); vi.stubGlobal('fetch', backend); resetCspReportLimit(); mocks.refresh.mockReset(); mocks.revalidate.mockReset();
  mocks.cookie = TOKEN; mocks.headers = new Headers({ 'x-real-ip': '198.51.100.7', 'user-agent': 'Mozilla/5.0 Test' });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the visitor address the admin app forwards', () => {
  const read = (headers: Record<string, string>, env = {}) => clientIpFromHeaders(new Headers(headers), env);

  it('trusts the header the hosting edge sets over a forwarding chain the caller typed', () => {
    expect(read({ 'x-real-ip': '198.51.100.7', 'x-forwarded-for': '1.2.3.4, 198.51.100.7' })).toBe('198.51.100.7');
    expect(read({ 'cf-connecting-ip': '203.0.113.5', 'x-real-ip': '198.51.100.7' }, { ADMIN_TRUSTED_IP_HEADER: 'cf-connecting-ip' })).toBe('203.0.113.5');
  });

  it('falls back to the first forwarded hop only when the trusted header is absent or malformed', () => {
    expect(read({ 'x-forwarded-for': '203.0.113.9, 10.0.0.2' })).toBe('203.0.113.9');
    expect(read({ 'x-real-ip': 'not-an-ip', 'x-forwarded-for': '203.0.113.9' })).toBe('203.0.113.9');
    expect(read({ 'x-forwarded-for': 'garbage' })).toBeNull();
    expect(read({})).toBeNull();
  });
});

describe('policy reports from admin pages', () => {
  const report = JSON.stringify({ 'csp-report': { 'effective-directive': 'script-src-elem', 'blocked-uri': 'https://evil.example/x.js', 'document-uri': 'https://admin.nexdo.test/users' } });
  const send = (body = report, ip = '198.51.100.7') => cspReport(new NextRequest('https://admin.nexdo.test/api/csp-report', { method: 'POST', headers: { 'content-type': 'application/csp-report', 'x-real-ip': ip, 'user-agent': 'Mozilla/5.0 Test' }, body }));

  it('asks browsers to report to the admin app itself', () => {
    expect(contentSecurityPolicy('nonce', { development: false })).toContain('report-uri /api/csp-report');
  });

  it('forwards a report unchanged with the client secret, address and browser, and answers 204', async () => {
    backend.mockResolvedValue(new Response(null, { status: 204 }));
    expect((await send()).status).toBe(204);
    expect(call(0)).toMatchObject({ url: 'http://backend.test/api/admin/security/csp-report', method: 'POST', raw: report });
    expect(call(0).headers).toMatchObject({ 'X-Admin-Client': SECRET, 'X-Admin-Client-IP': '198.51.100.7', 'X-Admin-Client-User-Agent': 'Mozilla/5.0 Test' });
    expect(call(0).headers.Authorization).toBeUndefined();
  });

  it('stops forwarding a flood from one visitor, drops oversized reports and never fails the browser', async () => {
    backend.mockResolvedValue(new Response(null, { status: 204 }));
    for (let index = 0; index < CSP_REPORTS_PER_IP + 5; index++) expect((await send()).status).toBe(204);
    expect(backend).toHaveBeenCalledTimes(CSP_REPORTS_PER_IP);
    expect((await send('x'.repeat(20_000), '198.51.100.8')).status).toBe(204);
    expect(backend).toHaveBeenCalledTimes(CSP_REPORTS_PER_IP);
    backend.mockRejectedValue(new Error('backend down'));
    expect((await send(report, '198.51.100.9')).status).toBe(204);
  });
});

describe('security actions', () => {
  it('sends an account action to the backend with the session, the administrator’s address and the reason', async () => {
    backend.mockResolvedValue(Response.json({ ok: true }));
    expect(await changeUserSecurity('user-1', 'suspend', '  Automated abuse  ')).toEqual({ ok: true });
    expect(call(0)).toMatchObject({ url: 'http://backend.test/api/admin/security/users/user-1', method: 'POST', body: { action: 'suspend', reason: 'Automated abuse' } });
    expect(call(0).headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, 'X-Admin-Client': SECRET, 'X-Admin-Client-IP': '198.51.100.7' });
    expect(mocks.revalidate).toHaveBeenCalledWith('/users/user-1');
  });

  it('refuses malformed input without calling the backend', async () => {
    expect(await changeUserSecurity('../admin', 'suspend', 'x')).toMatchObject({ ok: false });
    expect(await changeUserSecurity('user-1', 'delete_account', 'x')).toMatchObject({ ok: false });
    expect(await blockRecordedAddress('ip_short', '203.0.113.x', 'Password guessing', 24)).toMatchObject({ ok: false });
    expect(await blockRecordedAddress(IP_REF, '203.0.113.x', 'no', 24)).toMatchObject({ ok: false });
    expect(await blockRecordedAddress(IP_REF, '203.0.113.x', 'Password guessing', 24 * 5000)).toMatchObject({ ok: false });
    expect(await addBlock('country', 'FR', 'Password guessing', 24)).toMatchObject({ ok: false });
    expect(await removeBlock('../../x')).toMatchObject({ ok: false });
    expect(await handleAlert('cmalert0000000001', 'delete')).toMatchObject({ ok: false });
    expect(backend).not.toHaveBeenCalled();
  });

  it('shapes each block request for the backend', async () => {
    backend.mockImplementation(async () => Response.json({ ok: true }));
    await blockRecordedAddress(IP_REF, '203.0.113.x', 'Password guessing', 24);
    await addBlock('ip', ' 203.0.113.42 ', 'Scanner', 0);
    await addBlock('email_domain', 'spam.example', 'Fake sign-ups', 720);
    await removeBlock('cmblock0000000001');
    await handleAlert('cmalert0000000001', 'resolve');
    expect(backend.mock.calls.map((_, index) => call(index).body)).toEqual([
      { action: 'block_recorded_address', ipRef: IP_REF, address: '203.0.113.x', reason: 'Password guessing', hours: 24 },
      { action: 'block_address', address: '203.0.113.42', reason: 'Scanner', hours: 0 },
      { action: 'block_email_domain', domain: 'spam.example', reason: 'Fake sign-ups', hours: 720 },
      { action: 'unblock', id: 'cmblock0000000001' },
      { id: 'cmalert0000000001', action: 'resolve' },
    ]);
  });

  it('returns the backend’s own explanation when it refuses, and says so when the session is gone', async () => {
    backend.mockResolvedValue(Response.json({ error: 'That is the address you are using now. Blocking it would lock you out.', internal: 'dropped' }, { status: 409 }));
    expect(await addBlock('ip', '198.51.100.7', 'Testing', 1)).toEqual({ ok: false, error: 'That is the address you are using now. Blocking it would lock you out.' });
    mocks.cookie = undefined;
    expect(await removeBlock('cmblock0000000001')).toEqual({ ok: false, error: 'Your admin session expired. Sign in again.' });
    expect(backend).toHaveBeenCalledTimes(1);
  });
});

describe('the Security pages', () => {
  it('marks a tile above normal only for a real jump in something worth worrying about', () => {
    expect(unusual({ key: 'failedSignIns', last24h: 42, dailyAverage7d: 3.4 })).toBe(true);
    expect(unusual({ key: 'failedSignIns', last24h: 4, dailyAverage7d: 0 })).toBe(false); // Too few to matter.
    expect(unusual({ key: 'failedSignIns', last24h: 42, dailyAverage7d: 30 })).toBe(false); // An ordinary day.
    expect(unusual({ key: 'signIns', last24h: 500, dailyAverage7d: 90 })).toBe(false); // More sign-ins is not a threat.
  });

  it('shows the overview: tiles, the open alert with links, and the worst addresses and accounts', async () => {
    expect(securityOverviewSchema.safeParse(overview()).success).toBe(true);
    vi.mocked(adminData).mockResolvedValue(overview());
    render(await SecurityOverviewPage());
    expect(vi.mocked(adminData).mock.lastCall?.[0]).toBe('/api/admin/security/overview');
    const failed = screen.getByText('Failed sign-ins, last 24 hours').closest('article')!;
    expect(within(failed).getByText('42')).toBeTruthy();
    expect(failed.className).toContain('admin-security-unusual');
    expect(screen.getByText('Successful sign-ins, last 24 hours').closest('article')!.className).not.toContain('admin-security-unusual');
    expect(screen.getByText('Address 203.0.113.x failed to sign in to 6 different accounts in 15 minutes')).toBeTruthy();
    expect(screen.getByText('Events from 203.0.113.x').getAttribute('href')).toBe(`/security/events?ipRef=${IP_REF}`);
    expect(screen.getByText('Sam Carter').getAttribute('href')).toBe('/users/user-1#security');
    expect(screen.getByText('An email address with no account').getAttribute('href')).toBe(`/security/events?accountRef=acct_${'d'.repeat(32)}`);
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
  });

  it('blocks an address from the overview only after a reason is given, then reloads', async () => {
    vi.mocked(adminData).mockResolvedValue(overview());
    backend.mockResolvedValue(Response.json({ ok: true }));
    render(await SecurityOverviewPage());
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    const confirm = screen.getByRole('button', { name: 'Block address' }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Password guessing' } });
    fireEvent.change(screen.getByLabelText('For how long'), { target: { value: '1' } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    expect(call(0).body).toEqual({ action: 'block_recorded_address', ipRef: IP_REF, address: '203.0.113.x', reason: 'Password guessing', hours: 1 });
  });

  it('shows the backend’s refusal beside the button and does not reload', async () => {
    vi.mocked(adminData).mockResolvedValue(overview());
    backend.mockResolvedValue(Response.json({ error: 'That alert is already resolved.' }, { status: 404 }));
    render(await SecurityOverviewPage());
    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    expect((await screen.findByRole('alert')).textContent).toBe('That alert is already resolved.');
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it('sends only well-formed event filters to the backend and keeps them while paging', async () => {
    const data = { events: [event(), event({ id: 'cmevent0000000002', user: null, count: 14, label: 'Too many attempts', outcome: 'blocked', route: 'POST /api/auth/login', detail: { limit: 'login-account' } })], nextCursor: 'cmevent0000000002', types: [{ type: 'auth.login.failed', label: 'Wrong email or password' }] };
    expect(securityEventsSchema.safeParse(data).success).toBe(true);
    vi.mocked(adminData).mockResolvedValue(data);
    render(await SecurityEventsPage({ searchParams: Promise.resolve({ type: 'auth.login.failed', outcome: 'nonsense', userId: 'user-1', ipRef: "x' OR 1=1", hours: '168', cursor: '../etc' }) }));
    expect(vi.mocked(adminData).mock.lastCall?.[0]).toBe('/api/admin/security/events?type=auth.login.failed&userId=user-1&hours=168');
    expect(screen.getByText('Older events').getAttribute('href')).toBe('/security/events?type=auth.login.failed&userId=user-1&hours=168&cursor=cmevent0000000002');
    expect(screen.getByText('14 times')).toBeTruthy();
    expect(screen.getByText('limit: login-account')).toBeTruthy();
    expect(screen.getByText('No account with this email').getAttribute('href')).toBe(`/security/events?accountRef=${ACCOUNT_REF}`);
    expect(screen.getByLabelText('Remove account filter').getAttribute('href')).toBe('/security/events?type=auth.login.failed&hours=168');
  });

  it('lists active and ended blocks and removes one after confirmation', async () => {
    vi.mocked(adminData).mockResolvedValue({ blocks: [
      { id: 'cmblock0000000001', kind: 'ip', label: '203.0.113.x', reason: 'Password guessing', createdAt: '2026-12-14T09:00:00.000Z', createdBy: 'Ram', expiresAt: null, revokedAt: null, revokedBy: null, active: true },
      { id: 'cmblock0000000002', kind: 'email_domain', label: 'spam.example', reason: 'Fake sign-ups', createdAt: '2026-12-01T09:00:00.000Z', createdBy: 'Ram', expiresAt: null, revokedAt: '2026-12-02T09:00:00.000Z', revokedBy: 'Ram', active: false },
    ] });
    backend.mockResolvedValue(Response.json({ ok: true }));
    render(await SecurityBlocklistPage());
    expect(screen.getByText('Active blocks (1)')).toBeTruthy();
    expect(screen.getByText('spam.example')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove block' }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
    expect(call(0).body).toEqual({ action: 'unblock', id: 'cmblock0000000001' });
  });

  it('shows a user’s sessions and lets an administrator suspend only with a reason', async () => {
    expect(userSecuritySchema.safeParse(userSecurity()).success).toBe(true);
    const act = vi.fn(async () => ({ ok: true as const }));
    render(<UserSecurityPanel data={userSecurity()} act={act} />);
    expect(screen.getByText('Safari · iPhone')).toBeTruthy();
    expect(screen.getByText('Signed in on (1)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Suspend account' }));
    const confirm = screen.getAllByRole('button', { name: 'Suspend account' }).at(-1) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Automated abuse' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(act).toHaveBeenCalledWith('suspend', 'Automated abuse'));
  });

  it('offers to lift a suspension, cancel a required reset, and never to suspend an administrator', () => {
    render(<UserSecurityPanel data={userSecurity({ suspendedAt: '2026-12-14T09:00:00.000Z', suspendedReason: 'Automated abuse', passwordResetRequiredAt: '2026-12-14T09:00:00.000Z' })} act={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Lift suspension' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel required reset' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Suspend account' })).toBeNull();
    cleanup();
    render(<UserSecurityPanel data={userSecurity({ admin: true })} act={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Suspend account' })).toBeNull();
    expect(screen.getByText(/Administrator accounts cannot be suspended here/)).toBeTruthy();
  });
});
