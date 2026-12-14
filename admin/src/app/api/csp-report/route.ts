import type { NextRequest } from 'next/server';
import { backendFetch } from '@/server/backend';
import { clientIp, clientUserAgent } from '@/server/request';
import { allowCspReport } from '@/server/report-limit';

// Where browsers post Content Security Policy violations for the admin pages (report-uri in src/lib/csp.ts).
// Forwarded to the backend, which stores a few cleaned fields. Open to anyone by nature (the sign-in page
// reports too), so each visitor is limited here before anything is forwarded.
const MAX_BYTES = 16 * 1024;

const done = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

export async function POST(request: NextRequest) {
  const ip = clientIp(request);
  if (!allowCspReport(ip) || Number(request.headers.get('content-length') ?? '0') > MAX_BYTES) return done();
  const text = await request.text().catch(() => '');
  if (!text || text.length > MAX_BYTES) return done();
  // A report that cannot be delivered is dropped; the browser is never told.
  await backendFetch('/api/admin/security/csp-report', { method: 'POST', rawBody: text, clientIp: ip, clientUserAgent: clientUserAgent(request.headers), timeoutMs: 5_000 }).catch(() => undefined);
  return done();
}
