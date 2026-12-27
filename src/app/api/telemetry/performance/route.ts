import { z } from 'zod';
import { currentUser } from '@/server/auth';
import { recordWebSession } from '@/server/health/telemetry';

const measurement = z.number().int().nonnegative().max(3_600_000).optional();
const sample = z.object({
  LCP: measurement, INP: measurement, tasks: measurement, calendar: measurement, today: measurement,
  requests: z.number().int().min(0).max(100_000), refreshes: z.number().int().min(0).max(100_000),
  seconds: z.number().int().min(1).max(604800),
}).strict();

export async function POST(request: Request) {
  if (process.env.NEXDO_HEALTH_ENABLED !== 'true') return new Response(null, { status: 204 });
  if (request.headers.get('sec-fetch-site') !== 'same-origin') return new Response(null, { status: 403 });
  const bytes = Number(request.headers.get('content-length'));
  if (!Number.isInteger(bytes) || bytes < 1 || bytes > 1024) return new Response(null, { status: 413 });
  const parsed = sample.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  if (!await currentUser()) return new Response(null, { status: 401 });
  const { seconds, refreshes, requests, ...timings } = parsed.data;
  await recordWebSession({ ...timings, requests, refreshes, seconds,
    refreshesPerTenMinutes: Math.round(refreshes * 600 / seconds) });
  return new Response(null, { status: 204 });
}
