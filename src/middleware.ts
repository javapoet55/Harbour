import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { adminAppUrl } from '@/lib/admin-app-url';
import { contentSecurityPolicy, createNonce, cspHeaderName } from '@/lib/csp';
import { crossSiteWriteReason } from '@/lib/csrf';
import { CROSS_SITE_REPORT_PATH, crossSiteBlockedBody, crossSiteReportToken, type CrossSiteReport } from '@/lib/cross-site-report';

const PUBLIC = ['/signup-challenge', '/help', '/places-policy', '/login', '/signup', '/verify-email', '/reset-password', '/manifest.json', '/welcome', '/pricing', '/features/ai-assistant'];

/**
 * The admin portal moved to the standalone admin app. Old /admin links go to the same page there:
 * ADMIN_APP_URL + the path without /admin + the query string. Without ADMIN_APP_URL they are gone (404).
 */
function adminAppRedirect(req: NextRequest) {
  const { pathname, search } = req.nextUrl;
  const target = adminAppUrl(`${pathname.slice('/admin'.length) || '/'}${search}`);
  return target ? NextResponse.redirect(target, 308) : new NextResponse('Not Found', { status: 404 });
}

/** Refuses a data-changing request that a page on another site caused the browser to send. */
function crossSiteWriteBlocked(req: NextRequest, reason: string, event?: NextFetchEvent) {
  console.warn(JSON.stringify({ ts: new Date().toISOString(), level: 'warn', event: 'csrf.blocked', method: req.method, path: req.nextUrl.pathname, reason }));
  const report = reportCrossSiteWrite(req, reason);
  // Keep the report alive after the response where the platform allows; the refusal never waits for it.
  if (event) event.waitUntil(report); else void report;
  return NextResponse.json(crossSiteBlockedBody, { status: 403, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Tells this app's own server about the refusal so it reaches the security event log (the database is
 * not available here). It goes to this server on the local interface, never out to the internet, and
 * never throws: if it cannot be delivered, only the log entry is lost.
 */
async function reportCrossSiteWrite(req: NextRequest, reason: string) {
  try {
    const token = await crossSiteReportToken(process.env.HARBOR_SESSION_SECRET);
    if (!token) return;
    const trusted = process.env.AUTH_TRUSTED_IP_HEADER;
    const body: CrossSiteReport = {
      reason: reason.slice(0, 200), path: req.nextUrl.pathname.slice(0, 200), method: req.method.slice(0, 10),
      address: trusted ? req.headers.get(trusted)?.trim().slice(0, 64) ?? null : null,
      userAgent: req.headers.get('user-agent')?.slice(0, 400) ?? null,
    };
    await fetch(`http://127.0.0.1:${process.env.PORT || req.nextUrl.port || '3000'}${CROSS_SITE_REPORT_PATH}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(3000),
    });
  } catch { /* The request was refused either way. */ }
}

/**
 * Lets a page render with a Content Security Policy. The nonce travels to Next on the request headers
 * (Next stamps it on its own scripts; the root layout reads x-nonce) and to the browser on the response.
 */
function page(req: NextRequest) {
  const nonce = createNonce();
  const policy = contentSecurityPolicy(nonce);
  const headers = new Headers(req.headers);
  headers.set('x-nonce', nonce);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set(cspHeaderName(), policy);
  return response;
}

export function middleware(req: NextRequest, event?: NextFetchEvent) {
  const crossSite = crossSiteWriteReason(req);
  if (crossSite) return crossSiteWriteBlocked(req, crossSite, event);
  const { pathname } = req.nextUrl;
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return adminAppRedirect(req);
  // APIs answer in JSON and files are not documents: no page policy, no login redirect.
  if (pathname.startsWith('/api/') || pathname.startsWith('/_next') || pathname.includes('.')) return NextResponse.next();
  // Public share pages need no session.
  if (pathname.startsWith('/s/') || pathname.startsWith('/shared/shopping/')) return page(req);
  const session = req.cookies.get('harbor_session')?.value;
  if (!session && !PUBLIC.includes(pathname)) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }
  return page(req);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
