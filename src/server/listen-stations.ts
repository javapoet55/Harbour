import { blockedInput } from '@/lib/prompt-policy';
import { stations, type StationId, type StationData } from '@/lib/listen-stations';
import type { DiscoveryItem } from '@/lib/listen-discovery';
import { prisma } from './db';
import { previousDay } from './listen-discovery-policy';
import { rank, settings, type Ranking } from './listen-ranking';
import { readProfile } from './radio-profile';
import { matchesPreference } from '@/lib/radio-plan';

const categories = ['ai', 'tech', 'startups', 'business', 'science'];
const hour = 3600000;
const published = (item: DiscoveryItem) => Date.parse(item.publishedTime ?? item.publishedAt);
export function stationGroups(items: DiscoveryItem[], now: number, morning: number, weights: Ranking) {
  const groups = {} as StationData['groups'];
  const rules: Record<StationId, (item: DiscoveryItem, text: string, ai: boolean) => boolean> = {
    morning: (_, __, ai) => ai,
    breaking: (item) =>
      !!item.significant && now - published(item) <= 24 * hour && ['ai', 'tech'].includes(item.category),
    agents: (_, text) =>
      /\b(agents?|agentic|automation|mcp|model context protocol|workflows?)\b/i.test(text),
    developer: (_, text) =>
      /\b(developers?|coding|code|copilot|github|api|sdk|software engineering|codex|programming|compiler|debugging)\b/i.test(
        text,
      ),
    enterprise: (_, text, ai) =>
      ai &&
      /\b(enterprise|business(?:es)?|workplace|adoption|corporate|companies|deployment|strategy|productivity|transformation)\b/i.test(
        text,
      ),
    startup: (item, text) =>
      item.category === 'startups' ||
      /\b(startups?|funding|venture capital|seed round|series [a-f]|fundrais\w*)\b/i.test(text),
    research: (_, text, ai) =>
      ai &&
      /\b(research\w*|study|paper|breakthrough|benchmarks?|reasoning|inference|training|architecture|scientists?|neural|dataset)\b/i.test(
        text,
      ),
    podcasts: (item, _, ai) =>
      ai && (item.durationMinutes ?? 0) >= 20 && (item.durationMinutes ?? 0) <= 60,
    evening: (item) => ['ai', 'tech'].includes(item.category) && published(item) >= morning,
    weekly: (_, __, ai) => ai,
  };
  const playable = items.filter(item => item.kind !== 'article' ||
    (!item.aiRestricted && item.category !== 'india' && !blockedInput([item.title, item.publisher])));
  for (const { id } of stations) {
    const pool = playable.filter((item) => {
      if (item.kind !== (id === 'podcasts' ? 'audio' : 'article')) return false;
      const text = (item.title + ' ' + (item.storyKey ?? '')).replaceAll('-', ' ');
      const ai =
        item.category === 'ai' ||
        /\b(ai|artificial intelligence|llms?|machine learning|gpt|gemini|openai|anthropic|claude|chatgpt|deepmind)\b/i.test(
          text,
        );
      return rules[id](item, text, ai);
    });
    groups[id] = rank(
      pool,
      weights,
      now,
      [],
      undefined,
      id === 'breaking' ? 'latest' : id === 'weekly' ? 'weekly' : 'ranked',
      true,
    ).slice(0, id === 'morning' ? 5 : 10);
  }
  return groups;
}
// Older weekly stories and specialized picks may be outside Discover's top ten.
// Resolve only a stored article ID, never a client-provided URL.
export async function stationArticle(id: string) {
  const now = new Date();
  const runs = await prisma.listenDiscoveryRun.findMany({
    where: {
      status: 'SUCCESS',
      category: { in: categories },
      day: { gte: previousDay(7, now) },
      items: { contains: id },
    },
    select: { items: true },
    orderBy: [{ day: 'desc' }, { windowHour: 'desc' }],
  });
  for (const run of runs) {
    const match = (JSON.parse(run.items) as DiscoveryItem[]).find(
      (item) =>
        item.id === id &&
        item.kind === 'article' &&
        +now >= published(item) &&
        +now - published(item) <= 168 * hour,
    );
    if (match) return match;
  }
}
export async function stationData(owner: string, morning: number): Promise<StationData> {
  const now = new Date();
  const [runs, prefs, entries, config] = await Promise.all([
    prisma.listenDiscoveryRun.findMany({
      where: { status: 'SUCCESS', category: { in: categories }, day: { gte: previousDay(7, now) } },
      select: { items: true },
      orderBy: [{ day: 'desc' }, { windowHour: 'desc' }],
    }),
    prisma.listenDiscoveryPreference.findUnique({
      where: { userId: owner },
      select: { language: true, radioProfile: true },
    }),
    prisma.radioEntry.findMany({
      where: { userId: owner, kind: 'listenStation' },
      select: { key: true },
    }),
    prisma.listenRanking.findUnique({ where: { id: 'global' } }),
  ]);
  const profile = readProfile(prefs?.radioProfile);
  const language = profile?.language ?? prefs?.language ?? 'Any language';
  const items = runs
    .flatMap((run) => JSON.parse(run.items) as DiscoveryItem[])
    .filter(
      (item) =>
        (language === 'Any language' || item.language === language) &&
        item.url.startsWith('https://') &&
        (!profile || matchesPreference(item, profile)),
    );
  return {
    owner,
    saved: stations.filter((s) => entries.some((e) => e.key === s.id)).map((s) => s.id),
    groups: stationGroups(items, +now, morning, settings(config?.config)),
  };
}
