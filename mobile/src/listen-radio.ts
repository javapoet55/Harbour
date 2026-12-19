import { topics, type DiscoveryData, type DiscoveryItem } from './listen-discovery';

export const styles = { headline: 'Headlines', brief: 'AI briefs', article: 'Full articles' } as const;
export type Format = keyof typeof styles;
export const formats = Object.keys(styles) as Format[];
export const counts = [3, 5, 8];
export const topicName = (id: string) => topics.find((t) => t.id === id)?.label ?? 'News';
export const hints = {
  headline: 'Titles and publishers read by your device. No AI credits used.',
  brief:
    'About 1 min each. OpenAI uses the article and listening preferences for AI narration. Daily brief and monthly voice limits apply.',
  article: 'Full text read by your device. Listening times vary.',
};
export type Station = {
  channelId?: string;
  daily?: boolean;
  onReady?: () => void;
  owner: string;
  items: DiscoveryItem[];
  format: Format;
  index: number;
  mode?: string;
  feedback?: (vote: import('./radio-plan').Vote) => void;
  lens?: import('./radio-plan').Lens;
  budget?: { end: number; minutes: number; pool: DiscoveryItem[]; seconds: number[] };
  remember: (index: number) => void;
};
export type Preset = { count: number; format: Format; edition: string; cursor: number };
export const defaults: Preset = { count: 5, format: 'headline', edition: '', cursor: 0 };
export function restore(raw: string | null): Preset {
  try {
    const p = JSON.parse(raw || 'null');
    if (
      p &&
      counts.includes(p.count) &&
      formats.includes(p.format) &&
      typeof p.edition === 'string' &&
      Number.isInteger(p.cursor) &&
      p.cursor >= 0 &&
      p.cursor <= p.count
    )
      return p;
  } catch {}
  return defaults;
}
// Interleave the user's ranked feeds. Avoid repeating a story syndicated in another topic.
export function lineup(data: DiscoveryData, count: number) {
  const feeds = data.interests.map(
    (id) =>
      data.feeds
        .find((f) => f.category === id)
        ?.items.filter(
          (i) => i.kind === 'article' && (data.language === 'Any language' || i.language === data.language),
        ) ?? [],
  );
  // Rotate the lead topic between editions so smaller mixes include every interest over time.
  const date = data.feeds
    .filter((f) => data.interests.includes(f.category) && f.day)
    .map((f) => f.day!)
    .sort()
    .at(-1);
  if (date && feeds.length > count) {
    const shift = Math.floor(Date.parse(date) / 86400000) % feeds.length;
    feeds.push(...feeds.splice(0, shift));
  }
  const seen = new Set<string>(),
    result: DiscoveryItem[] = [];
  for (let n = 0; n < Math.max(0, ...feeds.map((f) => f.length)); n++) {
    for (const feed of feeds) {
      const item = feed[n];
      if (!item) continue;
      const keys = [
        item.id,
        item.url.split(/[?#]/)[0],
        item.storyKey,
        item.title.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ''),
      ].filter((k): k is string => !!k);
      if (keys.some((k) => seen.has(k))) continue;
      keys.forEach((k) => seen.add(k));
      result.push(item);
      if (result.length === count) return result;
    }
  }
  return result;
}
export function editionFor(items: DiscoveryItem[], format: Format) {
  return [format, ...items.map((i) => i.id)].join(':');
}
export function headline(item: DiscoveryItem) {
  return item.publisher + '. ' + item.title;
}

export function radioLead(item: DiscoveryItem, index: number) {
  const intro: Record<string, string> = {
    English: 'Welcome to your playlist on NexDo Radio.',
    Spanish: 'Te damos la bienvenida a tu selección diaria en NexDo Radio.',
    Tamil: 'நெக்ஸ்டூ ரேடியோவில் உங்கள் தினசரி செய்தித் தொகுப்புக்கு வரவேற்கிறோம்.',
    Hindi: 'नेक्सडू रेडियो पर आपकी पसंद की आज की खबरों में आपका स्वागत है।',
  };
  return (index === 0 && intro[item.language] ? intro[item.language] + ' ' : '') + headline(item);
}
