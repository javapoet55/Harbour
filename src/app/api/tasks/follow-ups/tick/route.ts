import { timingSafeEqual } from 'node:crypto';
import { healthRoute } from '@/server/health/telemetry';
import { runDueTaskFollowUps } from '@/server/task-follow-ups';

export const runtime = 'nodejs';
export const maxDuration = 60;

// Called by the worker every minute: retries calendar writes and replans that did not finish after a save.
export const POST = healthRoute('POST /api/tasks/follow-ups/tick', async (request: Request) => {
  const secret = process.env.HARBOR_CRON_SECRET;
  const provided = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + (secret || ''));
  if (!secret || provided.length !== expected.length || !timingSafeEqual(provided, expected)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return Response.json(await runDueTaskFollowUps());
});
