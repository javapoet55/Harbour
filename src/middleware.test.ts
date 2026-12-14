import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { middleware } from './middleware';
import { crossSiteReportToken } from '@/lib/cross-site-report';

afterEach(() => vi.unstubAllEnvs());

describe('expired session navigation', () => {
  it('leaves authentication failures to JSON APIs instead of redirecting to an HTML login', () => {
    expect(middleware(new NextRequest('http://localhost/api/assistant')).headers.get('location')).toBeNull();
  });
  it('never treats the mere existence of an invalid cookie as a reason to leave login', () => {
    expect(middleware(new NextRequest('http://localhost/login', { headers: { cookie: 'harbor_session=expired' } })).headers.get('location')).toBeNull();
    expect(middleware(new NextRequest('http://localhost/tasks')).headers.get('location')).toBe('http://localhost/login');
  });
});

describe('retired /admin pages', () => {
  const visit = (path: string, cookie?: string) => middleware(new NextRequest(`http://localhost${path}`, cookie ? { headers: { cookie } } : {}));

  it('permanently redirects to the same page in the admin app, keeping the query string', () => {
    vi.stubEnv('ADMIN_APP_URL', 'https://admin.nexdo.test');
    const cases = {
      '/admin': 'https://admin.nexdo.test/',
      '/admin/': 'https://admin.nexdo.test/',
      '/admin/users': 'https://admin.nexdo.test/users',
      '/admin/users/user-1?from=2026-09-01&to=2026-09-25': 'https://admin.nexdo.test/users/user-1?from=2026-09-01&to=2026-09-25',
      '/admin/login': 'https://admin.nexdo.test/login',
      '/admin/health?range=24H': 'https://admin.nexdo.test/health?range=24H',
    };
    for (const [path, target] of Object.entries(cases)) {
      const response = visit(path);
      expect(response.status, path).toBe(308);
      expect(response.headers.get('location'), path).toBe(target);
    }
    // Signed-in or not, the redirect comes first; nobody is sent to the app's /login instead.
    expect(visit('/admin/voice', 'harbor_session=valid').headers.get('location')).toBe('https://admin.nexdo.test/voice');
  });

  it('keeps a path prefix on ADMIN_APP_URL and tolerates a trailing slash', () => {
    vi.stubEnv('ADMIN_APP_URL', 'https://ops.nexdo.test/portal/');
    expect(visit('/admin/revenue?x=1').headers.get('location')).toBe('https://ops.nexdo.test/portal/revenue?x=1');
  });

  it('returns 404 when ADMIN_APP_URL is unset, blank or not an http(s) URL', () => {
    for (const value of [undefined, '', '   ', 'not a url', 'javascript:alert(1)']) {
      vi.stubEnv('ADMIN_APP_URL', value ?? '');
      if (value === undefined) delete process.env.ADMIN_APP_URL; // Restored by unstubAllEnvs.
      const response = visit('/admin/users');
      expect(response.status, String(value)).toBe(404);
      expect(response.headers.get('location')).toBeNull();
    }
  });

  it('matches only /admin and /admin/*, never /api/admin or look-alike paths', () => {
    vi.stubEnv('ADMIN_APP_URL', 'https://admin.nexdo.test');
    const api = visit('/api/admin/snapshot');
    expect(api.status).toBe(200);
    expect(api.headers.get('location')).toBeNull();
    expect(visit('/administrator').headers.get('location')).toBe('http://localhost/login');
    expect(visit('/admins/list').headers.get('location')).toBe('http://localhost/login');
  });
});

describe('cross-site writes', () => {
  const send = (path: string, method: string, headers: Record<string, string> = {}) => middleware(new NextRequest(`http://localhost${path}`, { method, headers }));

  it('refuses a write another site made the browser send, before any route runs', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const reports = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', reports);
    for (const path of ['/api/tasks', '/api/auth/login', '/api/account', '/api/auth/logout-everywhere']) {
      const response = send(path, path === '/api/account' ? 'DELETE' : 'POST', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', cookie: 'harbor_session=valid' });
      expect(response.status, path).toBe(403);
      expect(await response.json()).toMatchObject({ code: 'CROSS_SITE_REQUEST' });
    }
    expect(warn).toHaveBeenCalledTimes(4);
    expect(String(warn.mock.calls[0][0])).toContain('csrf.blocked');
    await vi.waitFor(() => expect(reports).toHaveBeenCalledTimes(4)); // One report each; see the next test.
    vi.unstubAllGlobals();
    warn.mockRestore();
  });

  it('reports the refusal to its own server for the security log, proving itself with the derived token', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('HARBOR_SESSION_SECRET', 's'.repeat(64));
    vi.stubEnv('AUTH_TRUSTED_IP_HEADER', 'x-real-ip');
    vi.stubEnv('PORT', '8080');
    const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', sent);
    const pending: Promise<unknown>[] = [];
    const request = new NextRequest('http://localhost/api/account', { method: 'DELETE', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'x-real-ip': '203.0.113.60', 'x-forwarded-for': '1.2.3.4', 'user-agent': 'Mozilla/5.0 Test' } });
    const response = middleware(request, { waitUntil: (promise: Promise<unknown>) => { pending.push(promise); } } as never);
    expect(response.status).toBe(403); // Answered before the report is sent.
    await Promise.all(pending);
    expect(sent).toHaveBeenCalledOnce();
    const [url, init] = sent.mock.calls[0];
    // To this server on the local interface, never to the host the browser named.
    expect(url).toBe('http://127.0.0.1:8080/api/internal/security/cross-site-report');
    expect(JSON.parse(String(init.body))).toEqual({ reason: 'origin:https://evil.example', path: '/api/account', method: 'DELETE', address: '203.0.113.60', userAgent: 'Mozilla/5.0 Test' });
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${await crossSiteReportToken('s'.repeat(64))}`);
    vi.unstubAllGlobals();
  });

  it('still refuses when the report cannot be sent or the secret is missing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sent = vi.fn(async () => { throw new Error('connection refused'); });
    vi.stubGlobal('fetch', sent);
    const blocked = () => send('/api/tasks', 'POST', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    vi.stubEnv('HARBOR_SESSION_SECRET', 's'.repeat(64));
    expect(blocked().status).toBe(403);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    vi.stubEnv('HARBOR_SESSION_SECRET', '');
    expect(blocked().status).toBe(403);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toHaveBeenCalledOnce(); // No secret, no report.
    vi.unstubAllGlobals();
  });

  it("lets the app's own pages and the phone apps write", () => {
    expect(send('/api/tasks', 'POST', { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' }).status).toBe(200);
    expect(send('/api/tasks', 'POST', { cookie: 'harbor_session=valid' }).status).toBe(200);
    expect(send('/api/moments/tick', 'POST', { authorization: 'Bearer cron' }).status).toBe(200);
  });

  it('never blocks a read, wherever it comes from', () => {
    expect(send('/api/tasks', 'GET', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }).status).toBe(200);
  });
});

describe('page content security policy', () => {
  const visit = (path: string, cookie = 'harbor_session=valid') => middleware(new NextRequest(`http://localhost${path}`, { headers: { cookie } }));
  const nonceOf = (response: Response) => /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];

  it('gives every page a policy with its own nonce and hands the nonce to the renderer', () => {
    const first = visit('/tasks');
    const second = visit('/tasks');
    expect(nonceOf(first)).toBeTruthy();
    expect(nonceOf(first)).not.toBe(nonceOf(second));
    // NextResponse.next({ request }) forwards overridden request headers under this prefix.
    expect(first.headers.get('x-middleware-request-x-nonce')).toBe(nonceOf(first));
    expect(first.headers.get('x-middleware-request-content-security-policy')).toBe(first.headers.get('content-security-policy'));
  });

  it('covers public pages too: login, sign-up and shared links', () => {
    for (const path of ['/login', '/signup', '/welcome', '/s/abc', '/shared/shopping/abc']) expect(nonceOf(visit(path, '')), path).toBeTruthy();
  });

  it('never trusts a nonce sent by the client', () => {
    const response = middleware(new NextRequest('http://localhost/tasks', { headers: { cookie: 'harbor_session=valid', 'x-nonce': 'attacker' } }));
    expect(response.headers.get('x-middleware-request-x-nonce')).not.toBe('attacker');
  });

  it('leaves JSON APIs and files alone', () => {
    for (const path of ['/api/tasks', '/manifest.json', '/sw.js']) expect(visit(path).headers.get('content-security-policy'), path).toBeNull();
  });

  it('only reports when CSP_REPORT_ONLY is true', () => {
    vi.stubEnv('CSP_REPORT_ONLY', 'true');
    const response = visit('/tasks');
    expect(response.headers.get('content-security-policy')).toBeNull();
    expect(response.headers.get('content-security-policy-report-only')).toContain("'strict-dynamic'");
  });
});
