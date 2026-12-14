// Shared by src/middleware.ts, which refuses a cross-site write, and the route that records the refusal.
//
// The middleware runs where the database is not available, so after answering 403 it tells the app's
// own server what happened with one small request to this path. The request proves where it came from
// with a token derived from the session secret, which only the server knows; anyone else gets 401.
// If that report fails for any reason the refusal itself is unaffected: only the log entry is lost.
export const CROSS_SITE_REPORT_PATH = '/api/internal/security/cross-site-report';
export const crossSiteBlockedBody = { code: 'CROSS_SITE_REQUEST', error: 'This request was blocked because it did not come from Nexdo.' };

export type CrossSiteReport = { reason: string; path: string; method: string; address: string | null; userAgent: string | null };

/** SHA-256 of a fixed label and the session secret, in hex. Web Crypto, so it runs in the middleware too. */
export async function crossSiteReportToken(secret: string | undefined) {
  if (!secret || secret.length < 16) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`nexdo:cross-site-report:${secret}`));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
