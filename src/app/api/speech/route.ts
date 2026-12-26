import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { voiceAllowanceResponse } from '@/server/voice/usage';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { speechStream } from '@/server/voice/speech-stream';
import { observedFetch } from '@/server/health/telemetry';
import { healthRoute } from '@/server/health/telemetry';
import { nexdoPersonality } from "@/server/assistant-personality";
import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';

export const runtime = 'nodejs';

async function healthHandlerPOST(req: Request) {
  try {
    const user = await requireUser();
    const expectedOwner = req.headers?.get('x-nexdo-owner');
    if (expectedOwner && expectedOwner !== user.id) return Response.json({ error: 'Account changed. Refresh and try again.' }, { status: 409 });
    if (user?.preference?.voiceEnabled === false) return Response.json({ error: 'Spoken replies are disabled in Settings.' }, { status: 403 });
    const body = await req.json().catch(() => null);
    if (typeof body?.text !== 'string' || !body.text.trim() || body.text.length > 4000) {
      return Response.json({ error: 'Speech requires between 1 and 4,000 characters.' }, { status: 400 });
    }
    if (blockedInput(body.text)) return blockedResponse();
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return Response.json({ error: 'OpenAI voice is not configured.' }, { status: 503 });
    const allowance = await voiceAllowanceResponse(user.id, user.timeZone);
    if (allowance) return allowance;
    await takeAiQuota(user, 'spoken_replies');
    const response = await observedFetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'gpt-4o-mini-tts', voice: 'coral', input: body.text.trim(),
        instructions: nexdoPersonality,
        response_format: 'mp3', stream_format: 'sse',
      }),
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(45000)]),
    });
    const audio = response.ok ? await speechStream(response).catch((error) => {
      if (req.signal.aborted) throw error; // The listener left; the provider did nothing wrong.
      return null;
    }) : null;
    if (!audio) { await refundAiQuota(user, 'spoken_replies'); return Response.json({ error: 'OpenAI voice is temporarily unavailable. You can still read the answer.' }, { status: 502 }); }
    return new Response(audio, {
      headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store' },
    });
  } catch (err) {
    return jsonError(err);
  }
}

export const POST = healthRoute('POST /api/speech', healthHandlerPOST);
