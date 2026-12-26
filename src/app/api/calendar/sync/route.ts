import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { replanSummary, syncDueConnections, syncOne } from '@/server/calendar-sync-schedule';
import { jsonError } from '@/lib/http';

// The worker calls repeatedly, so each call is short. A plain cron job calls once and gets a longer run.
const WORKER_BUDGET_MS = 40_000;
const CRON_BUDGET_MS = 240_000;

/** When the worker's run began, from its request body. Null for a plain cron job. */
async function runStarted(req: Request) {
  const body = await req.text().then((text) => (text ? JSON.parse(text) : null)).catch(() => null);
  const before = typeof body?.before === 'string' ? new Date(body.before) : null;
  return before && Number.isFinite(+before) ? new Date(Math.min(+before, Date.now())) : null;
}

async function healthHandlerPOST(req: Request) {
  try {
    const cronSecret = process.env.HARBOR_CRON_SECRET;
    if (cronSecret && req.headers.get('authorization') === `Bearer ${cronSecret}`) {
      const before = await runStarted(req);
      return NextResponse.json(await syncDueConnections({ before: before ?? new Date(), budgetMs: before ? WORKER_BUDGET_MS : CRON_BUDGET_MS }));
    }
    const user = await requireUser();
    const connections = await prisma.calendarConnection.findMany({ where: { userId: user.id } });
    const results = [];
    for (const connection of connections) results.push((await syncOne(connection)).result);
    return NextResponse.json({ results, replans: [await replanSummary(user.id)] });
  } catch (error) { return jsonError(error); }
}

export const POST = healthRoute('POST /api/calendar/sync', healthHandlerPOST);
