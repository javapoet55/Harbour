import { RecordingBusy, acquireRecording } from '@/server/listen-shared';
import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/server/db';
import { healthRoute } from '@/server/health/telemetry';
import { requireUser } from '@/server/auth';
import { quotaDay } from '@/server/ai-quota';
import { voiceAllowanceResponse, recordVoiceUsage } from '@/server/voice/usage';
import { headline } from '@/lib/listen-radio';
import { catalog } from '@/lib/listen-discovery';
import { stationArticle } from '@/server/listen-stations';
import { discoveryData } from '@/server/listen-discovery';
import { previousDay } from '@/server/listen-discovery-policy';
import { MAX_STORIES, produce } from '@/server/daily-mix';
import { lens } from '@/server/radio-profile';
import { jsonError } from '@/lib/http';
export const maxDuration = 120;
const story = z.string().regex(/^[a-f0-9]{64}$/);
const mixSchema = z
  .object({
    ids: z
      .array(story)
      .min(1)
      .max(MAX_STORIES)
      .refine((ids) => new Set(ids).size === ids.length),
    index: z
      .number()
      .int()
      .min(0)
      .max(MAX_STORIES - 1),
    lens: lens.optional(),
  })
  .strict();
const schema = z.union([mixSchema, z.object({ pick: story, station: z.literal(true).optional() }).strict()]);
// Keep each on-demand article out of the fixed Daily Mix lineup. The date
// prefix lets the existing expiry sweep clean up both kinds of recordings.
const pickScope = (day: string, id: string) => day + ':pick:' + id;
const headers = { 'Cache-Control': 'private, no-store' };
const reply = (value: object, status = 200) => Response.json(value, { status, headers });
export const POST = healthRoute('POST /api/listen/daily', async (req: Request) => {
  try {
    const user = await requireUser(),
      userId = user.id,
      now = new Date();
    const { day } = quotaDay(user.timeZone, now);
    if (!req.body || !req.headers.get('content-type')?.startsWith('application/json'))
      return reply({ error: 'JSON required.' }, 400);
    const reader = req.body.getReader(),
      chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > 8192) {
        await reader.cancel();
        return reply({ error: 'Too large.' }, 413);
      }
      chunks.push(value);
    }
    const input = schema.safeParse(await new Response(Buffer.concat(chunks)).json().catch(() => null)).data;
    if (!input) return reply({ error: 'Invalid recording request.' }, 400);
    const pick = 'pick' in input;
    const a = pick ? { ids: [input.pick], index: 0, lens: undefined } : input;
    if (!a.ids[a.index]) return reply({ error: 'Invalid daily lineup.' }, 400);
    if (blockedInput(a.lens)) return blockedResponse();
    if (user.preference?.voiceEnabled === false)
      return reply({ error: 'Enable voice in Settings to play AI audio.' }, 403);
    const db = prisma.dailyClip,
      scope = { userId, day: pick ? pickScope(day, a.ids[0]) : day };
    const lineup = () =>
      db.findMany({
        where: scope,
        orderBy: { slot: 'asc' },
        select: { story: true, details: true, transcript: true },
      });
    let rows = await lineup();
    if (!rows.length) {
      if (!process.env.OPENAI_API_KEY) return reply({ error: 'GPT voice is not configured.' }, 503);
      const blocked = await voiceAllowanceResponse(userId, user.timeZone);
      if (blocked) return blocked;
      // Stations include weekly and specialist stories outside the daily top ten.
      // Resolve by trusted ID and reuse the same per-account recording as Daily Picks.
      const entries = await (async () => {
        if (pick && input.station) return [await stationArticle(input.pick)];
        const data = await discoveryData(userId);
        const pool = pick
          ? [...data.feeds.flatMap(catalog), ...data.saved]
          : data.feeds.flatMap((f) => f.items);
        return a.ids.map((id) => pool.find((i) => i.id === id && i.kind === 'article'));
      })();
      if (entries.some((i) => !i)) return reply({ error: pick && input.station ? 'Refresh stations or skip this story.' : 'Refresh your daily picks.' }, 409);
      if (
        entries.some(
          (i) => i?.aiRestricted || i?.category === 'india' || blockedInput([i?.title, i?.publisher]),
        )
      )
        return blockedResponse();
      // Slot zero is unique per account and local day. Competing lineups cannot both commit.
      try {
        await db.createMany({
          data: entries.map((item, slot) => ({
            ...scope,
            slot,
            story: item!.id,
            details: JSON.stringify(item),
          })),
        });
      } catch (e) {
        if ((e as { code?: string }).code !== 'P2002') throw e;
      }
      rows = await lineup();
      await db.deleteMany({ where: { day: { lt: previousDay(2) } } });
    }
    if (rows.map((r) => r.story).join() !== a.ids.join())
      return reply({ error: 'Today’s mix is already set. Refresh Listen to replay it.' }, 409);
    const current = rows[a.index];
    const result = (text: string) =>
      reply({
        owner: userId,
        text,
        audio: '/api/listen/daily?day=' + day + '&story=' + current.story + (pick ? '&pick=1' : ''),
      });
    if (current.transcript) return result(current.transcript);
    if (!process.env.OPENAI_API_KEY) return reply({ error: 'GPT voice is unavailable.' }, 503);
    const blocked = await voiceAllowanceResponse(userId, user.timeZone);
    if (blocked) return blocked;
    const key = { ...scope, slot: a.index },
      lease = randomUUID();
    const claim = await db.updateMany({
      where: { ...key, transcript: null, attempts: { lt: 3 }, OR: [{ until: null }, { until: { lt: now } }] },
      data: { lease, sharedKey:null, until: new Date(+now + 130000), attempts: { increment: 1 } },
    });
    // Preserve the error status for older clients. Only offer local speech for
    // this account's locked mix, never for access, policy or lineup errors.
    function unavailable(reason: 'busy' | 'exhausted' | 'failed') {
      const error = {
        busy: 'This recording is still being prepared.',
        exhausted: 'This recording is unavailable for today.',
        failed: 'Could not record this conversation.',
      }[reason];
      const item = JSON.parse(current.details);
      const fallback = !pick && item.id === current.story && !item.aiRestricted &&
        item.category !== 'india' && !blockedInput([item.title, item.publisher])
        ? { owner: userId, text: headline(item), fallback: reason }
        : undefined;
      return reply({ error, ...fallback }, reason === 'failed' ? 502 : 409);
    }
    if (!claim.count) {
      // A concurrent request may have finished since the initial lineup read.
      const latest = await db.findFirst({
        where: { ...key, story: current.story },
        select: { transcript: true, until: true, attempts: true },
      });
      if (!latest) return reply({ error: 'Refresh your mix.' }, 409);
      if (latest.transcript) return result(latest.transcript);
      return unavailable(latest.attempts >= 3 && (!latest.until || latest.until <= new Date())
        ? 'exhausted' : 'busy');
    }
    try {
      const clip = await produce(JSON.parse(current.details), a.index, rows.length, a.lens, lease, pick, acquireRecording);
      await recordVoiceUsage(
        userId,
        user.timeZone,
        pick ? 'pick-' + day + '-' + current.story : 'daily-' + day + '-' + a.index,
        Math.ceil(clip.seconds),
        now,
      );
      const saved = await db.updateMany({
        where: { ...key, lease },
        data: { wav: clip.wav, transcript: clip.transcript, lease: null, until: null },
      });
      if (!saved.count) return reply({ error: 'Refresh your mix.' }, 409);
      return result(clip.transcript);
    } catch (e) {
      const busy=e instanceof RecordingBusy;
      await db.updateMany({ where: { ...key, lease }, data: {
        lease: null, until: null, sharedKey:null, ...(busy?{attempts:{decrement:1}}:{}),
      } });
      if(busy)return unavailable('busy');
      return unavailable('failed');
    }
  } catch (e) {
    return jsonError(e);
  }
});
export const GET = healthRoute('GET /api/listen/daily', async (req: Request) => {
  try {
    const user = await requireUser(),
      params = new URL(req.url).searchParams;
    const id = story.safeParse(params.get('story')).data,
      day = params.get('day');
    if (!id || !day || day !== quotaDay(user.timeZone).day) return reply({ error: 'Mix expired.' }, 404);
    const row = await prisma.dailyClip.findUnique({
      where: {
        userId_day_story: {
          userId: user.id,
          day: params.get('pick') === '1' ? pickScope(day, id) : day,
          story: id,
        },
      },
      select: { wav: true },
    });
    if (!row?.wav) return reply({ error: 'Unavailable.' }, 404);
    const bytes = Buffer.from(row.wav),
      range = req.headers.get('range');
    const meta = { ...headers, 'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes' };
    if (!range) return new Response(bytes, { headers: { ...meta, 'Content-Length': String(bytes.length) } });
    const m = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = Number(m?.[1]),
      end = Math.min(Number(m?.[2] || bytes.length - 1), bytes.length - 1);
    if (!m || start > end)
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': 'bytes */' + bytes.length },
      });
    return new Response(bytes.subarray(start, end + 1), {
      status: 206,
      headers: {
        ...meta,
        'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
        'Content-Length': String(end - start + 1),
      },
    });
  } catch (e) {
    return jsonError(e);
  }
});
