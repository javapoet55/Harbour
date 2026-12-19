import { readPdf, type PdfText } from '@/server/listen-pdf';
import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { healthRoute } from '@/server/health/telemetry';
import { takeAiQuota, refundAiQuota } from '@/server/ai-quota';
import { voiceAllowanceResponse, recordVoiceUsage } from '@/server/voice/usage';
import { jsonError } from '@/lib/http';
import { pdfLimit, podcastLimit } from '@/lib/listen';
import { settings, plan, speak } from '@/server/listen';
import { ArticleError, articleUrl, fetchArticle } from '@/server/listen-article';

export const runtime = 'nodejs';
export const maxDuration = 120;
class LibraryFullError extends Error {}
const libraryFull = 'Your library holds 20 podcasts. Delete one before creating another.';
const headers = { 'Cache-Control': 'private, no-store' };
const fail = (error: string, status = 400) => Response.json({ error }, { status, headers });
const select = {
  id: true,
  title: true,
  sourceUrl: true,
  language: true,
  minutes: true,
  format: true,
  position: true,
  parts: { orderBy: { sequence: 'asc' }, select: { speaker: true, words: true, page: true, ready: true } },
} as const;

export const GET = healthRoute('GET /api/listen', async (req: Request) => {
  try {
    const { id: userId } = await requireUser();
    const id = new URL(req.url).searchParams.get('audio');
    if (id === null)
      return Response.json(
        await prisma.listenEpisode.findMany({ where: { userId }, select, orderBy: { createdAt: 'desc' } }),
        { headers },
      );
    const episode = await prisma.listenEpisode.findFirst({
      where: { userId, id },
      select: { parts: { orderBy: { sequence: 'asc' }, select: { audio: true } } },
    });
    if (!episode) return fail('Episode unavailable.', 404);
    if (!episode.parts.length || episode.parts.some((p) => !p.audio))
      return fail('Finish generating audio first.', 409);
    const bytes = Buffer.concat(episode.parts.map((p) => p.audio!));
    const meta = {
      ...headers,
      'Content-Type': 'audio/mpeg',
      'Accept-Ranges': 'bytes',
      'Content-Disposition': 'inline; filename="NexDo-' + id + '.mp3"',
    };
    const range = req.headers.get('range');
    if (!range) return new Response(bytes, { headers: { ...meta, 'Content-Length': String(bytes.length) } });
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    const start = Number(match?.[1]),
      end = Math.min(Number(match?.[2] || bytes.length - 1), bytes.length - 1);
    if (!match || start > end)
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': 'bytes */' + bytes.length },
      });
    return new Response(bytes.subarray(start, end + 1), {
      status: 206,
      headers: {
        ...meta,
        'Content-Length': String(end - start + 1),
        'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
      },
    });
  } catch (e) {
    return jsonError(e);
  }
});

const action = z.object({
  id: z.string().min(1).max(100),
  action: z.enum(['next', 'delete', 'progress']),
  position: z.number().min(0).max(86400).optional(),
});
export const POST = healthRoute('POST /api/listen', async (req: Request) => {
  try {
    const user = await requireUser(),
      userId = user.id;
    const upload = req.headers.get('content-type')?.startsWith('multipart/form-data');
    const limit = upload ? pdfLimit + 16384 : 2048;
    const length = Number(req.headers.get('content-length'));
    if (length > limit) return fail('File too large.', 413);
    if (!req.body) return fail('Missing request.');
    const reader = req.body.getReader();
    let size = 0;
    const chunks: Uint8Array[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        await reader.cancel();
        return fail('File too large.', 413);
      }
      chunks.push(value);
    }
    const body = new Response(Buffer.concat(chunks), {
      headers: { 'Content-Type': req.headers.get('content-type') || '' },
    });
    const parsed = upload ? null : action.safeParse(await body.json().catch(() => null)).data;
    if (!upload && !parsed) return fail('Invalid request.');
    if (parsed && parsed.action !== 'next') {
      const where = { userId, id: parsed.id };
      if (parsed.action === 'progress' && parsed.position === undefined) return fail('Missing playback position.');
      const result =
        parsed.action === 'delete'
          ? await prisma.listenEpisode.deleteMany({ where })
          : await prisma.listenEpisode.updateMany({ where, data: { position: parsed.position } });
      return result.count ? Response.json({ ok: true }, { headers }) : fail('Episode unavailable.', 404);
    }
    if (!process.env.OPENAI_API_KEY) return fail('Audio generation is not configured.', 503);
    if (user.preference?.voiceEnabled === false) return fail('Enable spoken replies in Settings first.', 403);
    if (upload) {
      const form = await body.formData().catch(() => null);
      const pdf = form?.get('pdf');
      const rawUrl = form?.get('url');
      const opts = settings.safeParse(form && Object.fromEntries(form)).data;
      if (!opts || (pdf !== null && rawUrl !== null) || (pdf === null && rawUrl === null))
        return fail('Choose exactly one source: a PDF or a public webpage URL.');
      if (blockedInput([opts.focus,rawUrl])) return blockedResponse();
      let sourceUrl: string | null = null;
      let document: PdfText | undefined;

      if (typeof rawUrl === 'string') {
        try { sourceUrl = articleUrl(rawUrl).href; }
        catch (error) { return fail(error instanceof ArticleError ? error.message : 'Invalid webpage URL.'); }
      } else {
        if (!(pdf instanceof File) || pdf.size > pdfLimit || !pdf.name.toLowerCase().endsWith('.pdf'))
          return fail('Choose a valid PDF up to 4 MB.');
        const data = Buffer.from(await pdf.arrayBuffer());
        if (data.subarray(0, 5).toString() !== '%PDF-' || !data.subarray(-2048).includes('%%EOF'))
          return fail('Invalid or incomplete PDF.');
        const result = await readPdf(data);
        if (result === 'restricted') return blockedResponse();
        if (result === 'busy') return fail('PDF processing is busy. Try again shortly.', 503);
        if (result === 'invalid') return fail('Use an unlocked PDF with selectable text, up to 200 pages and 60,000 characters.', 422);
        document = result;
      }
      const { language, format, minutes, requestId } = opts;
      const prior = await prisma.listenEpisode.findFirst({ where: { userId, requestId }, select });
      if (prior) return Response.json(prior, { headers });
      if ((await prisma.listenEpisode.count({ where: { userId } })) >= podcastLimit)
        return fail(libraryFull, 409);
      const blocked = await voiceAllowanceResponse(userId, user.timeZone);
      if (blocked) return blocked;
      await takeAiQuota(user, 'listen');
      try {
        const source = document ?? await fetchArticle(sourceUrl!);
        if ('title' in source && blockedInput([source.title, source.text])) {
          await refundAiQuota(user, 'listen');
          return blockedResponse();
        }
        const { title, parts } = await plan(source, opts);
        // The early check avoids model spend when full. The serializable check and
        // insert enforce the same per-user cap against concurrent generations.
        for (let attempt = 0; ; attempt++) {
          try {
            const result = await prisma.$transaction(async (tx) => {
              const existing = await tx.listenEpisode.findFirst({ where: { userId, requestId }, select });
              if (existing) return { episode: existing, created: false };
              if (await tx.listenEpisode.count({ where: { userId } }) >= podcastLimit)
                throw new LibraryFullError();
              return { episode: await tx.listenEpisode.create({
                data: { userId, title, sourceUrl, language, format, minutes, requestId, parts: { create: parts } },
                select,
              }), created: true };
            }, { isolationLevel: 'Serializable' });
            if (!result.created) await refundAiQuota(user, 'listen');
            return Response.json(result.episode, { headers });
          } catch (error) {
            // Retry only transaction write conflicts, not the paid model call.
            if (attempt < 2 && typeof error === 'object' && error !== null && 'code' in error && error.code === 'P2034') continue;
            throw error;
          }
        }
      } catch (error) {
        await refundAiQuota(user, 'listen');
        // A repeated request may have completed concurrently; return the saved episode instead.
        const saved = await prisma.listenEpisode.findFirst({ where: { userId, requestId }, select });
        if (saved) return Response.json(saved, { headers });
        if (error instanceof LibraryFullError) return fail(libraryFull, 409);
        if (error instanceof ArticleError) return fail(error.message, 422);
        if (document) return fail('Could not narrate this PDF. Try a shorter document or retry later.', 502);
        return fail('Could not create the article podcast. Try another readable webpage or retry later.', 502);
      }
    }
    if (!parsed) return fail('Missing episode.');
    const id = parsed.id;
    const row = await prisma.listenEpisode.findFirst({ where: { id, userId }, select: {...select, requestId:true} });
    if (!row) return fail('Episode unavailable.', 404);
    const {requestId, ...episode}=row;
    const sequence = episode.parts.findIndex((part) => !part.ready);
    if (sequence < 0) return Response.json(episode, { headers });
    const blocked = await voiceAllowanceResponse(userId, user.timeZone);
    if (blocked) return blocked;
    const lease = randomUUID(),
      key = { episodeId: id, sequence };
    const claim = await prisma.listenPart.updateMany({
      where: { ...key, ready: false, attempts: { lt: 5 }, OR: [{ until: null }, { until: { lt: new Date() } }] },
      data: { lease, until: new Date(Date.now() + 90000), attempts: { increment: 1 } },
    });
    if (!claim.count)
      return fail('Audio is already processing or the five attempts for this section are exhausted.', 409);
    const part = episode.parts[sequence];
    try {
      const audio = await speak(episode.language, part.speaker, part.words, requestId);
      // Speech MP3 output at 128 kbps. Count estimated listening seconds once per section.
      await recordVoiceUsage(
        userId,
        user.timeZone,
        'listen-' + id + '-' + sequence,
        Math.ceil(audio.length / 16000),
      );
      const saved = await prisma.listenPart.updateMany({
        where: { ...key, lease },
        data: { audio: new Uint8Array(audio), ready: true, lease: null, until: null },
      });
      if (!saved.count) return fail('Episode changed. Refresh the library.', 409);
      part.ready = true;
      return Response.json(episode, { headers });
    } catch {
      await prisma.listenPart.updateMany({ where: { ...key, lease }, data: { lease: null, until: null } });
      return fail('Audio paused. Resume in your library to retry this section.', 502);
    }
  } catch (e) {
    return jsonError(e);
  }
});
