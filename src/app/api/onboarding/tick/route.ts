import { timingSafeEqual } from 'node:crypto';
import { runOnboardingEmails } from '@/server/onboarding-agent';
import { healthRoute } from '@/server/health/telemetry';

export const runtime = 'nodejs';
export const POST = healthRoute('POST /api/onboarding/tick', async (request: Request) => {
  const secret = process.env.HARBOR_CRON_SECRET;
  const provided = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + (secret || ''));
  if (!secret || provided.length !== expected.length || !timingSafeEqual(provided, expected)) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  return Response.json(await runOnboardingEmails());
});
