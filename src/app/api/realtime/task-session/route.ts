import { allowUnscreenedMedia, mediaRefusal } from '@/server/ai-preflight';
import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { voiceAllowanceResponse } from '@/server/voice/usage';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { foodVoiceContextSchema, foodVoiceSessionConfiguration } from '@/server/voice/food';
import { observedFetch } from '@/server/health/telemetry';
import { healthRoute } from '@/server/health/telemetry';
import { voiceSessionConfiguration, calendarVoiceSessionConfiguration } from '@/server/voice/configuration';
import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };

async function healthHandlerPOST(req: Request) {
  try {
    const user = await requireUser();
    if (!allowUnscreenedMedia) return mediaRefusal();
    const consent = await req.json().catch(() => null);
    if (consent?.consent !== true) return Response.json({ error: 'Allow voice sharing before starting.' }, { status: 400, headers });
    if (blockedInput(consent.foodContext)) return blockedResponse();
    const key = process.env.OPENAI_API_KEY;
    if (!key) return Response.json({ error: 'Voice task creation is not configured yet. Please add your task manually.' }, { status: 503, headers });
    const foodContext = consent.scope === 'food' ? foodVoiceContextSchema.safeParse(consent.foodContext) : null;
    if (foodContext && !foodContext.success) return Response.json({ error: 'Choose an item before starting food voice.' }, { status: 400, headers });
    const session = foodContext?.success ? foodVoiceSessionConfiguration(user.timeZone, foodContext.data) : consent.scope === 'calendar' ? calendarVoiceSessionConfiguration(user.timeZone) : voiceSessionConfiguration(user.timeZone);
    const model = session.model;
    const allowance = await voiceAllowanceResponse(user.id, user.timeZone);
    if (allowance) return allowance;
    await takeAiQuota(user, 'voice_tasks');
    const response = await observedFetch('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(20000)]),
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: 60 },
        session,
      }),
    });
    if (!response.ok) {
      // Never log response bodies, prompts, credentials, or user data.
      console.error('Voice session rejected', { status: response.status });
      const error = response.status === 429
        ? 'Voice is temporarily at capacity. Please try again shortly.'
        : response.status === 400
          ? 'Voice setup could not be completed. Please try again after the service is updated.'
          : 'Couldn’t connect to voice. Please try again shortly.';
      await refundAiQuota(user, 'voice_tasks');
      return Response.json({ error }, { status: 502, headers });
    }
    const result = await response.json();
    if (typeof result.value !== 'string' || typeof result.expires_at !== 'number') throw new Error('Invalid session');
    return Response.json({ value: result.value, expiresAt: result.expires_at, model }, { headers });
  } catch (error) {
    if (error instanceof Error && ['UNAUTHENTICATED', 'AI_DAILY_LIMIT_REACHED', 'AI_QUOTA_UNAVAILABLE'].includes(error.message)) return jsonError(error);
    return Response.json({ error: 'Voice connection unavailable. Please try again later.' }, { status: 502, headers });
  }
}

export const POST = healthRoute('POST /api/realtime/task-session', healthHandlerPOST);
