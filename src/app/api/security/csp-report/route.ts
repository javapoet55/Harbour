import { recordCspReport } from '@/server/security/csp-report';
import { consumeLimit } from '@/server/signup/abuse';
import { currentSecurityContext } from '@/server/security/refs';

export const runtime = 'nodejs';
const done = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

/**
 * Where browsers post Content Security Policy violations for the web app's pages (the report-uri in
 * src/lib/csp.ts). Open to anyone by nature, so it is limited to 30 reports per address per 15 minutes,
 * reads at most 16 KB, stores a few cleaned fields and always answers 204.
 */
export async function POST(request: Request) {
  try {
    const context = await currentSecurityContext(request);
    // No readable address (the trusted header is not configured): one shared allowance for everyone.
    await consumeLimit('csp-report', context.ipRef ?? 'unknown', context.ipRef ? 30 : 300);
    const length = Number(request.headers.get('content-length') ?? '0');
    if (length > 16 * 1024) return done();
    await recordCspReport(await request.text(), { app: 'web', request, context });
  } catch { /* Over the limit, or the limiter is unavailable: drop the report. */ }
  return done();
}
