import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { stationGroups } from './listen-stations';
import { featuredId, stations, stationSession, type StationData } from '@/lib/listen-stations';
import { defaults } from './listen-ranking';
import { listenTabs, type DiscoveryItem } from '@/lib/listen-discovery';
import { GET, POST } from '@/app/api/listen/stations/route';
import { prisma } from './db';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/server/auth', () => ({ requireUser: auth }));
const now = Date.parse('2026-12-17T20:00:00Z');
const story = (title: string, hours = 1, extra: Partial<DiscoveryItem> = {}): DiscoveryItem => ({
  id: randomUUID(),
  title,
  category: 'ai',
  url: 'https://openai.com/news/' + randomUUID(),
  kind: 'article',
  publisher: 'OpenAI',
  language: 'English',
  publishedAt: new Date(now - hours * 3600000).toISOString().slice(0, 10),
  publishedTime: new Date(now - hours * 3600000).toISOString(),
  ...extra,
});
describe('Featured Brief stations', () => {
  it('rotates at local boundaries including midnight', () => {
    expect([0, 4, 5, 11, 12, 16, 17, 21, 22, 23].map(featuredId)).toEqual([
      'research',
      'research',
      'morning',
      'morning',
      'breaking',
      'breaking',
      'evening',
      'evening',
      'research',
      'research',
    ]);
    expect(stations.map((s) => s.id)).toHaveLength(10);
    expect(listenTabs).toEqual(['Discover', 'Stations', 'My Library', 'Create']);
    for (const file of ['listen-stations.ts', 'use-listen-stations.ts', 'listen-discovery.ts']) {
      expect(readFileSync('mobile/src/' + file, 'utf8')).toBe(readFileSync('src/lib/' + file, 'utf8'));
    }
  });
  it('builds distinct lineups with real dates, significance, topics and podcast lengths', () => {
    const urgent = story('AI agent update', 1, { significant: true }),
      research = story('Neural research advances', 85, { significant: true });
    const episode = story('Model interview', 1, { kind: 'audio', durationMinutes: 42 });
    const groups = stationGroups(
      [
        urgent,
        { ...urgent, id: randomUUID() },
        episode,
        story('No duration', 1, { kind: 'audio' }),
        story('Too long', 1, { kind: 'audio', durationMinutes: 61 }),
        research,
        story('Old research', 169),
        story('Developer tools', 21, { category: 'tech' }),
        story('Enterprise strategy'),
        story('Seed round'),
        story('New benchmarks'),
        story('New chips'),
        story('Robotics news'),
        story('Algorithms'),
      ],
      now,
      now - 12 * 3600000,
      defaults,
    );
    expect(groups.morning).toHaveLength(5);
    expect(groups.breaking.map((i) => i.title)).toEqual([urgent.title]);
    expect(groups.agents).toHaveLength(1);
    expect(groups.evening.some((i) => i.title === 'Developer tools')).toBe(false);
    expect(groups.podcasts.map((i) => i.id)).toEqual([episode.id]);
    expect(groups.weekly.some((i) => i.id === research.id)).toBe(true);
    expect(groups.weekly.some((i) => i.title === 'Old research')).toBe(false);
    expect(groups.research.map((i) => i.title)).toEqual(['New benchmarks']);
    const data: StationData = { owner: 'a', groups, saved: [] };
    for (const s of stations) {
      expect(groups[s.id].length).toBeGreaterThan(0);
      const session = stationSession(s, data, 1, now);
      if (s.id === 'podcasts') {
        expect(session).toBeUndefined();
        continue;
      }
      expect(session?.budget?.end).toBe(now + s.minutes * 60000);
      expect(session?.format).toBe('article');
      expect(session?.owner).toBe('a');
    }
    expect(
      stationSession(stations[0], { ...data, groups: { ...groups, morning: [] } }, 1, now),
    ).toBeUndefined();
  });
  it('persists bookmarks idempotently for the authenticated owner only', async () => {
    const create = () =>
      prisma.user.create({
        data: { name: 'Test', email: randomUUID() + '@example.test', passwordHash: 'fixture' },
      });
    const a = await create(),
      b = await create();
    const path = 'https://example.org/api/listen/stations?';
    const save = (id: string, add: boolean) =>
      POST(
        new Request(path + 'id=' + id + '&saved=' + add, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
      );
    const read = async () => {
      const res = await GET(new Request(path + 'morning=' + Date.now()));
      expect(res.headers.get('Cache-Control')).toContain('no-store');
      return res.json();
    };
    auth.mockResolvedValue(a);
    expect((await save('fake', true)).status).toBe(400);
    await save('agents', true);
    await save('agents', true);
    expect((await read()).saved).toEqual(['agents']);
    auth.mockResolvedValue(b);
    await save('agents', false);
    expect((await read()).saved).toEqual([]);
    auth.mockResolvedValue(a);
    expect((await read()).saved).toEqual(['agents']);
    await save('agents', false);
    expect((await read()).saved).toEqual([]);
  });
});
