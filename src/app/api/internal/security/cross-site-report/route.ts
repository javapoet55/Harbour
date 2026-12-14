import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { crossSiteReportToken } from '@/lib/cross-site-report';
import { recordSecurityEvent } from '@/server/security/events';
import { contextForAddress } from '@/server/security/refs';

export const runtime = 'nodejs';

const input = z.object({
  reason: z.string().max(200), path: z.string().max(200), method: z.string().max(10),
  address: z.string().max(64).nullable(), userAgent: z.string().max(400).nullable(),
});

/**
 * Records a cross-site write that src/middleware.ts refused. Only the middleware can call this: it sends
 * a token derived from the session secret. One row per address, origin and path per ten minutes, with a count.
 */
export async function POST(request: Request) {
  const expected = await crossSiteReportToken(process.env.HARBOR_SESSION_SECRET);
  const supplied = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!expected || !supplied || !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const parsed = input.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: 'Invalid report' }, { status: 400 });
  const report = parsed.data;
  const context = contextForAddress(report.address, report.userAgent);
  await recordSecurityEvent({
    type: 'request.cross_site_blocked', outcome: 'blocked', context, route: `${report.method} ${report.path}`, detail: { reason: report.reason },
    fold: { key: `${context.ipRef ?? 'unknown'}:${report.reason}:${report.path}`, windowMs: 10 * 60_000 },
  });
  return new Response(null, { status: 204 });
}
