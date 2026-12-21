import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { healthRoute } from '@/server/health/telemetry';
import { jsonError } from '@/lib/http';
import { suggestionInput, suggestInterest } from '@/server/interest-suggestions';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { defaultInterests } from '@/lib/custom-interests';
import { profile, interpret } from '@/server/radio-profile';

const input = z.discriminatedUnion('action', [
  suggestionInput,
  z.object({ action: z.literal('preview'), prompt: z.string().trim().min(1).max(1200), profile }).strict(),
  z.object({ action: z.literal('save'), profile }).strict(),
  z.object({ action: z.literal('clear') }).strict(),
]);
function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
export const POST = healthRoute('POST /api/listen/profile', async (req: Request) => {
  try {
    const user = await requireUser(),
      userId = user.id;
    if (!req.body || !req.headers.get('content-type')?.startsWith('application/json'))
      return reply({ error: 'JSON required.' }, 400);
    const stream = req.body.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.length;
      if (size > 16384) {
        await stream.cancel();
        return reply({ error: 'Request too long.' }, 413);
      }
      chunks.push(value);
    }
    const data = input.safeParse(await new Response(Buffer.concat(chunks)).json().catch(() => null)).data;
    if (!data) return reply({ error: 'Check topics, language, time and profile fields.' }, 400);
    if (blockedInput(data)) return blockedResponse();
    if (data.action === 'suggest') {
      if (!process.env.OPENAI_API_KEY)
        return reply({ error: 'AI suggestions are unavailable. You can still enter your own choices.' }, 503);
      const started = new Date();
      await takeAiQuota(user, 'listen_profile', started);
      try {
        const suggestions = await suggestInterest(data.name, data.field);
        if (suggestions.length) return reply({ suggestions });
      } catch {
        // Never return the provider response or an unvalidated suggestion to the client.
      }
      await refundAiQuota(user, 'listen_profile', started);
      return reply({ error: 'No suggestions available. Try a more specific interest or enter your own choices.' }, 502);
    }
    if (data.action === 'preview') {
      if (!process.env.OPENAI_API_KEY)
        return reply({ error: 'AI setup is unavailable. Edit the fields manually.' }, 503);
      await takeAiQuota(user, 'listen_profile');
      try {
        return reply({ profile: await interpret(data.prompt, data.profile) });
      } catch {
        return reply(
          { error: 'Could not interpret that request. Try a shorter instruction or edit the fields.' },
          502,
        );
      }
    }
    if (data.action === 'clear') {
      await prisma.listenDiscoveryPreference.updateMany({ where: { userId }, data: { radioProfile: null } });
      return reply({ profile: null });
    }
    const radioProfile = JSON.stringify(data.profile);
    await prisma.listenDiscoveryPreference.upsert({
      where: { userId },
      update: { radioProfile },
      create: {
        userId,
        radioProfile,
        interests: JSON.stringify(defaultInterests),
        language: 'Any language',
      },
    });
    return reply({ profile: data.profile });
  } catch (e) {
    return jsonError(e);
  }
});
