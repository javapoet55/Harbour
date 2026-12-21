import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { z } from 'zod';
import { prisma } from '@/server/db';
import { healthRoute } from '@/server/health/telemetry';
import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';
import { profile, lens, storedProfile } from '@/server/radio-profile';
import { answer, history, changes, meetingMatches, reminder } from '@/server/radio-tools';
import { takeAiQuota, refundAiQuota } from '@/server/ai-quota';
import { catalog } from '@/lib/listen-discovery';
import { discoveryData } from '@/server/listen-discovery';
import { sameStory, publisher } from '@/server/listen-ranking';
import { dayKey } from '@/server/listen-discovery-policy';
const id = z.string().regex(/^[a-f0-9]{64}$/);
const key = z.string().trim().min(1).max(80);
const input = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }),
  z.object({ action: z.literal('saveStation'), name: key, profile }),
  z.object({ action: z.literal('delete'), kind: z.enum(['station', 'vault', 'vote']), key }),
  z.object({ action: z.literal('vote'), id, direction: z.enum(['more', 'less']) }),
  z.object({ action: z.literal('vault'), id, note: z.string().trim().max(6000) }),
  z.object({ action: z.literal('calendar') }),
  z.object({ action: z.literal('changes') }),
  z.object({
    action: z.literal('schedule'),
    routine: z.enum(['Weekdays', 'Weekends', 'Daily']),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
  z.object({
    action: z.literal('insight'),
    id,
    task: z.enum(['why', 'compare', 'ask', 'translate']),
    language: z.enum(['English', 'Spanish', 'Tamil', 'Hindi']),
    question: z.string().trim().max(500).optional(),
    previous: z.object({question:z.string().max(500),answer:z.string().max(1200)}).strict().optional(),
    lens: lens.optional(),
  }),
]);
function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}
export const POST = healthRoute('POST /api/listen/studio', async (req: Request) => {
  try {
    const user = await requireUser(),
      userId = user.id;
    if (!req.body || !req.headers.get('content-type')?.startsWith('application/json'))
      return reply({ error: 'JSON required.' }, 400);
    const reader = req.body.getReader(),
      chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > 30000) {
        await reader.cancel();
        return reply({ error: 'Too large.' }, 413);
      }
      chunks.push(value);
    }
    const a = input.safeParse(await new Response(Buffer.concat(chunks)).json().catch(() => null)).data;
    if (!a) return reply({ error: 'Check the request and try again.' }, 400);
    if ((a.action === 'insight' || a.action === 'saveStation') && blockedInput(a)) return blockedResponse();
    const db = prisma.radioEntry;
    async function put(kind: string, key: string, data: object) {
      const where = { userId, kind, key },
        value = JSON.stringify(data);
      if (
        !(await db.findUnique({ where: { userId_kind_key: where } })) &&
        (await db.count({ where: { userId, kind } })) >= (kind === 'station' ? 12 : 100)
      )
        return reply({ error: 'Remove an older entry first.' }, 409);
      await db.upsert({ where: { userId_kind_key: where }, create: { ...where, value }, update: { value } });
      return reply({ ok: true });
    }
    if (a.action === 'list') {
      const entries = await db.findMany({ where: { userId, kind: { in: ['station', 'vault', 'vote'] } }, orderBy: { updatedAt: 'desc' } });
      return reply({ entries: entries.map(({ kind, key, value }) => {
        const data = JSON.parse(value);
        if (kind === 'station') data.profile = storedProfile(data.profile);
        return { kind, key, ...data };
      }) });
    }
    if (a.action === 'delete') {
      await db.deleteMany({ where: { userId, key: a.key, kind: a.kind } });
      return reply({ ok: true });
    }
    if (a.action === 'saveStation') return await put('station', a.name, { profile: a.profile });
    if (a.action === 'schedule') return reply({ task: reminder(a.routine, a.time, user.timeZone) });
    const data = await discoveryData(userId);
    const items = data.feeds.flatMap(catalog).filter((i) => i.kind === 'article');
    if (a.action === 'calendar') {
      const now = new Date();
      const events = await prisma.calendarEvent.findMany({
        where: {
          userId,
          deletedAt: null,
          completedAt: null,
          startAt: { gte: now, lt: new Date(+now + 86400000) },
        },
        select: { title: true },
        take: 40,
        orderBy: { startAt: 'asc' },
      });
      return reply({ ids: meetingMatches(events, items) });
    }
    if (a.action === 'changes') {
      const all = await history(),
        today = dayKey();
      const prior = all.filter((i) => i.day !== today);
      if (!prior.length) return reply({ error: 'Yesterday’s edition is unavailable.' }, 404);
      const current = data.feeds
        .filter((f) => f.day === today && prior.some((i) => i.category === f.category))
        .flatMap((f) => f.items.filter((i) => !f.editionIds || f.editionIds.includes(i.id)))
        .filter((i) => i.kind === 'article');
      return reply({ changes: changes(current, prior) });
    }
    const item = [...items, ...data.saved].find((i) => i.kind === 'article' && i.id === a.id);
    if (!item) return reply({ error: 'This story expired. Refresh your mix.' }, 404);
    if (a.action === 'vote')
      return await put('vote', item.id, {
        direction: a.direction,
        category: item.category,
        publisher: item.publisher,
        title: item.title,
      });
    if (a.action === 'vault') {
      const prior = await db.findUnique({ where: { userId_kind_key: { userId, kind: 'vault', key: item.id } } });
      const saved: string = prior ? JSON.parse(prior.value).note : '';
      const note = !a.note || saved === a.note ? saved : [saved, a.note].filter(Boolean).join('\n');
      if (note.length > 6000)
        return reply({ error: 'Notes for this story are full. Copy them before removing the entry.' }, 409);
      return await put('vault', item.id, { title: item.title, url: item.url, note, publisher: item.publisher });
    }
    if (!process.env.OPENAI_API_KEY) return reply({ error: 'AI insights are not configured.' }, 503);
    if (a.task === 'ask' && !a.question) return reply({ error: 'Enter your question first.' }, 400);
    const others: typeof items = [];
    if (a.task === 'compare') {
      const seen = new Set([publisher(item)]);
      for (const v of await history()) {
        if (v.id === item.id || seen.has(publisher(v)) || !sameStory(item, v)) continue;
        seen.add(publisher(v));
        others.push(v);
        if (others.length === 2) break;
      }
      if (!others.length)
        return reply({ error: 'A second publisher covering this story is not available yet.' }, 422);
    }
    const now = new Date();
    if ([item, ...others].some(i => i.aiRestricted || i.category === 'india' || blockedInput(i.title))) return blockedResponse();
    await takeAiQuota(user, 'listen_insight', now);
    try {
      const result = await answer(item, a, others);
      if (result) return reply(result);
    } catch {
      /* No charge for failed reads. */
    }
    await refundAiQuota(user, 'listen_insight', now);
    return reply({ error: 'Unable to read enough sources. Try another story.' }, 422);
  } catch (e) {
    return jsonError(e);
  }
});
