import { z } from 'zod';
import { youtubeRequest } from './youtube-picks';

const channel = 'UCIALMKvObZNtJ6AmdCLP7Lg';
const official = 'iEpJwprxDdk';
const id = z.string().regex(/^[a-zA-Z0-9_-]{11}$/);
const broadcast = z.object({
  id,
  snippet: z.object({
    channelId: z.literal(channel),
    liveBroadcastContent: z.literal('live'),
    title: z.string().regex(/bloomberg (business news|television|tv) live/i),
  }),
  status: z.object({ privacyStatus: z.literal('public'), embeddable: z.literal(true) }),
});

let current = official;
let searchAfter = 0;
let cache: { expires: number; pending: Promise<string | null> } | undefined;

async function check(key: string, candidates: string[]) {
  const result = await youtubeRequest('videos', {
    id: candidates.join(','), part: 'snippet,status',
    fields: 'items(id,snippet(channelId,liveBroadcastContent,title),status(privacyStatus,embeddable))',
  }, key);
  for (const item of result.items) {
    const live = broadcast.safeParse(item);
    if (live.success && candidates.includes(live.data.id)) return live.data.id;
  }
  return null;
}

async function resolveBroadcast(key: string) {
  const live = await check(key, [...new Set([current, official])]);
  if (live) return live;
  // Search only if the original stream rotated. Limit expensive searches per process.
  if (Date.now() < searchAfter) return null;
  searchAfter = Date.now() + 6 * 3600000;
  const result = await youtubeRequest('search', {
    part: 'id', channelId: channel, eventType: 'live', type: 'video',
    videoEmbeddable: 'true', maxResults: '10', fields: 'items(id/videoId)',
  }, key);
  const candidates = result.items.flatMap(item => {
    const parsed = z.object({ id: z.object({ videoId: id }) }).safeParse(item);
    return parsed.success ? [parsed.data.id.videoId] : [];
  });
  return candidates.length ? check(key, candidates) : null;
}

export function bloombergLive() {
  const key = process.env.YOUTUBE_API_KEY?.trim();
  if (!key) return Promise.resolve(null);
  if (cache && Date.now() < cache.expires) return cache.pending;
  const pending = resolveBroadcast(key).catch(() => null).then(value => {
    if (value) current = value;
    return value;
  });
  cache = { expires: Date.now() + 300000, pending };
  return pending;
}
