import { allowUnscreenedMedia, mediaRefusal } from '@/server/ai-preflight';
import { voiceAllowanceResponse } from '@/server/voice/usage';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { voiceAudioInput } from '@/server/voice/audio-input';
import { observedFetch } from '@/server/health/telemetry';
import { healthRoute } from '@/server/health/telemetry';
import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';

export const runtime = 'nodejs';
const headers = { 'Cache-Control': 'private, no-store' };

async function healthHandlerPOST(req: Request) {
  try {
    const user = await requireUser();
    const consent = await req.json().catch(() => null);
    if (!allowUnscreenedMedia) {
      return consent?.scope === 'shopping'
        ? mediaRefusal('Update NexDo for on-device shopping dictation. For now, tap the text field and use your keyboard microphone or type your items.')
        : mediaRefusal();
    }
    if (consent?.consent !== true) return Response.json({ error: 'Allow voice sharing before starting.' }, { status: 400, headers });
    const key = process.env.OPENAI_API_KEY;
    if (!key) return Response.json({ error: 'Live transcription is not configured yet. You can still type your question.' }, { status: 503, headers });
    // Continuous dictation needs server VAD; gpt-live-transcribe rejects it.
    const transcription = consent.scope === 'shopping'
      ? { model: 'gpt-4o-transcribe', language: 'en', prompt: 'English grocery list dictation. Use English text and Latin-script spellings for grocery names, including regional ingredients such as urad dal, chana dal, curry leaves and chillies. Preserve spoken quantities, units, brands and sizes. Do not invent items or transcribe silence.' }
      : { model: 'gpt-4o-transcribe' };
    const session = { type: 'transcription', audio: { input: { transcription, ...voiceAudioInput() } } };
    const model = 'gpt-4o-transcribe';
    const allowance = await voiceAllowanceResponse(user.id, user.timeZone);
    if (allowance) return allowance;
    await takeAiQuota(user, 'live_transcription');
    const response = await observedFetch('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(20000)]),
      body: JSON.stringify({
        expires_after: { anchor: 'created_at', seconds: 60 },
        session,
      }),
    });
    if (!response.ok) { await refundAiQuota(user, 'live_transcription'); return Response.json({ error: 'Couldn’t connect to live transcription. Please try again later.' }, { status: 502, headers }); }
    const result = await response.json();
    if (typeof result.value !== 'string' || typeof result.expires_at !== 'number') throw new Error('Invalid session');
    return Response.json({ value: result.value, expiresAt: result.expires_at, model }, { headers });
  } catch (error) {
    if (error instanceof Error && ['UNAUTHENTICATED', 'AI_DAILY_LIMIT_REACHED', 'AI_QUOTA_UNAVAILABLE'].includes(error.message)) return jsonError(error);
    return Response.json({ error: 'Voice connection unavailable. Please try again later.' }, { status: 502, headers });
  }
}

export const POST = healthRoute('POST /api/realtime/transcription-session', healthHandlerPOST);
