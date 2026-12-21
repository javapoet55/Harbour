import { z } from 'zod';
import { jsonError } from '@/lib/http';
import { blockedResponse } from '@/lib/prompt-policy';
import { requireUser } from '@/server/auth';
import { healthRoute } from '@/server/health/telemetry';
import { taskGreetingCache } from '@/server/voice/task-greeting';
import { allowedRealtimeText } from '@/server/ai-preflight';
import { realtimeReply } from '@/server/voice/task-realtime';
import { voiceAllowanceResponse } from '@/server/voice/usage';

const request = z.object({ consent: z.literal(true), text: z.string().trim().min(1).max(500) }).strict();
const headers = { 'Cache-Control': 'private, no-store' };

async function reply(req: Request) {
  try {
    const user = await requireUser();
    if (user.preference?.voiceEnabled === false)
      return Response.json({ error: 'Spoken replies are disabled in Settings.' }, { status: 403, headers });
    const parsed = request.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: 'Invalid voice request.' }, { status: 400, headers });
    if (!allowedRealtimeText(parsed.data.text, '')) return blockedResponse();
    const allowance = await voiceAllowanceResponse(user.id, user.timeZone);
    if (allowance) return allowance;
    // The app reports elapsed session time, including playback. Do not also
    // charge the general speech endpoint's daily quota for each task turn.
    const text = parsed.data.text;
    const audioHeaders = { ...headers, 'Content-Type': 'audio/wav' };
    const cached = taskGreetingCache.get(user, text);
    if (cached) return new Response(cached, { headers: audioHeaders });
    const key = process.env.OPENAI_API_KEY;
    if (!key) return Response.json({ error: 'Voice is unavailable.' }, { status: 503, headers });
    try {
      const audio = await realtimeReply({ key, userId: user.id, signal: req.signal }, text);
      taskGreetingCache.put(user, text, audio);
      return new Response(audio, { headers: audioHeaders });
    } catch {
      return Response.json({ error: 'OpenAI audio is unavailable.' }, { status: 502, headers });
    }
  } catch (error) { return jsonError(error); }
}

export const POST = healthRoute('POST /api/voice/task-reply', reply);
