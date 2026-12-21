import { it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { prisma } from './db';
import { POST as profileRoute } from '@/app/api/listen/profile/route';
import { POST as toolsRoute } from '@/app/api/listen/studio/route';
import { POST as read } from '@/app/api/listen/reader/route';
import { GET } from '@/app/api/listen/discovery/route';
import { initial, personalized, slots, excerpt, shareCode, readCode, rankVotes } from '@/lib/radio-plan';
import { storedProfile } from './radio-profile';
import { changes, reminder, meetingMatches } from './radio-tools';
import type { DiscoveryItem, DiscoveryData } from '@/lib/listen-discovery';
const m = vi.hoisted(() => ({ user: vi.fn(), fetch: vi.fn(), article: vi.fn(), data: vi.fn(), history: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser: m.user }));
vi.mock('@/server/health/telemetry', () => ({
  healthRoute: (_: string, fn: unknown) => fn,
  observedFetch: m.fetch,
}));
vi.mock('@/server/listen-discovery', () => ({ discoveryData: m.data }));
vi.mock('@/server/listen-article', () => ({ fetchArticle: m.article, ArticleError: class extends Error {} }));
vi.mock('@/server/radio-tools', async (original) => ({
  ...(await original<typeof import('./radio-tools')>()),
  history: m.history,
}));
const owner = crypto.randomUUID(),
  other = crypto.randomUUID();
const story = (n: number, title: string, publisher = 'Reuters'): DiscoveryItem => ({
  category: 'ai',
  id: n.toString().padStart(64, '0'),
  publisher,
  title,
  language: 'English',
  kind: 'article',
  url: 'https://' + publisher.toLowerCase() + '.com/news/' + n,
  publishedAt: '2026-12-15',
});
const item = story(1, 'Voice AI for booking appointments');
const data: DiscoveryData = {
  language: 'English',
  interests: ['ai'],
  saved: [],
  feeds: [
    {
      category: 'ai',
      status: 'Today',
      day: '2026-12-15',
      items: [
        story(2, 'Fundraising round'),
        story(3, 'Startup fundraising drives a merger'),
        item,
        story(4, 'More voice AI', 'Other'),
      ],
    },
  ],
};
const p = {
  ...initial(data),
  focus: 'Voice AI',
  sources: 'Reuters',
  blocked: 'Other',
  avoid: 'fundraising',
  exceptions: 'merger',
  role: 'Private role',
  minutes: 18,
};
const url = 'https://nexdo.test/api/listen';
function req(body: object, route = toolsRoute) {
  return route(
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  );
}
function response(text: string) {
  return Response.json({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
  });
}
beforeAll(async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test');
  for (const id of [owner, other])
    await prisma.user.create({ data: { id, email: id + '@nexdo.test', name: 'Test', passwordHash: 'unused' } });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
});
beforeEach(() => {
  m.user.mockReset().mockResolvedValue({ id: owner, timeZone: 'UTC' });
  m.fetch.mockReset();
  m.data.mockReset().mockResolvedValue(data);
  m.article.mockReset().mockResolvedValue({ text: 'An update from the publisher.' });
  m.history.mockReset().mockResolvedValue([]);
});
it('previews without persistence then saves only the signed-in profile and clears it', async () => {
  m.fetch.mockResolvedValueOnce(response(JSON.stringify(p)));
  const result = await req(
    { action: 'preview', prompt: '18 minutes on voice AI', profile: initial(data) },
    profileRoute,
  );
  expect((await result.json()).profile).toEqual(p);
  expect(await prisma.listenDiscoveryPreference.findUnique({ where: { userId: owner } })).toBeNull();
  expect((await req({ action: 'save', profile: p, userId: other }, profileRoute)).status).toBe(400);
  expect((await req({ action: 'save', profile: p }, profileRoute)).status).toBe(200);
  expect(
    JSON.parse(
      (await prisma.listenDiscoveryPreference.findUniqueOrThrow({ where: { userId: owner } })).radioProfile!,
    ),
  ).toEqual(p);
  await req({ action: 'clear' }, profileRoute);
  expect(
    (await prisma.listenDiscoveryPreference.findUniqueOrThrow({ where: { userId: owner } })).radioProfile,
  ).toBeNull();
});
it('keeps a preferred Daily Mix separate from a named custom station', async () => {
  const daily = { ...p, daily: true, minutes: 0, mode: 'Driving', topics: ['custom:Voice AI'] };
  const station = { ...p, daily: false, mode: 'Workout', format: 'brief', count: 5 };
  expect((await req({ action: 'save', profile: daily }, profileRoute)).status).toBe(200);
  expect((await req({ action: 'saveStation', profile: station, name: 'Run' })).status).toBe(200);
  try {
    const stored = await prisma.listenDiscoveryPreference.findUniqueOrThrow({ where: { userId: owner } });
    expect(JSON.parse(stored.radioProfile!)).toEqual(daily);
    const { entries } = await (await req({ action: 'list' })).json();
    expect(entries).toContainEqual({ kind: 'station', key: 'Run', profile: station });
  } finally {
    await req({ action: 'delete', kind: 'station', key: 'Run' });
    await req({ action: 'clear' }, profileRoute);
  }
});
it('keeps radio settings when retiring a topic in an existing profile', () => {
  expect(storedProfile({...p,topics:['india','sports']})).toEqual({...p,topics:['sports']});
  expect(storedProfile({...p,topics:['india']})).toEqual({...p,topics:['ai','business','tech']});
});
it('rejects invalid profiles and malformed AI output', async () => {
  for (const diff of [{ topics: [] }, { topics: ['bad'] }, { time: '25:70' }, { minutes: 61 }, { limit: -1 }])
    expect((await req({ action: 'save', profile: { ...p, ...diff } }, profileRoute)).status).toBe(400);
  m.fetch.mockResolvedValueOnce(response('not json'));
  expect((await req({ action: 'preview', prompt: 'test', profile: p }, profileRoute)).status).toBe(502);
});
it('enforces exclusions, source blocks, conditional exceptions and focus', () => {
  expect(personalized(data, p).map((v) => v.item.id)).toEqual([item.id, story(3, '').id]);
  expect(personalized(data, { ...p, language: 'Tamil' })).toEqual([]);
});
it.each([2, 5, 10, 15, 18, 30, 45, 60])('plans within %i minutes, including at a different speed', (minutes) => {
  const pool = Array.from({ length: 40 }, (_, i) => story(i, 'A short headline'));
  for (const speed of [0.75, 1, 1.5, 2]) {
    const queue = slots(pool, minutes * 60, minutes === 2 ? 'headline' : 'article', speed, minutes);
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.reduce((n, i) => n + i.seconds, 0)).toBeLessThanOrEqual(minutes * 60);
  }
  expect(slots(pool, 2, 'article', 1, minutes)).toHaveLength(0);
  expect(excerpt('word '.repeat(800), 60, 1).split(' ').length).toBeLessThan(136);
});
it('scopes station, feedback and vault records to the owner', async () => {
  await req({ action: 'saveStation', name: 'Morning', profile: p });
  await req({ action: 'vote', id: item.id, direction: 'more' });
  await req({ action: 'vault', id: item.id, note: 'private' });
  expect((await (await req({ action: 'list' })).json()).entries).toHaveLength(3);
  m.user.mockResolvedValue({ id: other, timeZone: 'UTC' });
  await req({ action: 'delete', kind: 'vault', key: item.id });
  expect((await (await req({ action: 'list' })).json()).entries).toHaveLength(0);
  expect((await (await GET(new Request(url))).json()).votes).toHaveLength(0);
  expect(await prisma.radioEntry.count({ where: { userId: owner } })).toBe(3);
});
it('limits sharing to public settings and refuses unsupported categories', () => {
  const code = shareCode(p);
  expect(code).not.toContain(p.role);
  expect(readCode(code, initial(data)).focus).toBe(p.focus);
  expect(() => readCode(code.replace('"ai"', '"bogus"'), initial(data))).toThrow();
});
it('synthesizes only if two publishers can be read and cites actual sources', async () => {
  const request = { action: 'insight', task: 'compare', id: item.id, language: 'Hindi' };
  expect((await req(request)).status).toBe(422);
  expect(m.fetch).not.toHaveBeenCalled();
  m.history.mockResolvedValue([story(7, item.title, 'MIT')]);
  m.fetch.mockResolvedValueOnce(response('समाचार'));
  const result = await (await req(request)).json();
  expect(result.sources).toHaveLength(2);
  expect(result.language).toBe('Hindi');
  expect((await req({ ...request, id: 'a'.repeat(64) })).status).toBe(404);
});
it('only sends audience preferences when making an AI brief', async () => {
  const lens = { role: p.role, style: 'Detailed', level: 'Advanced', focus: p.focus };
  await req({ mode: 'article', id: item.id, lens }, read);
  expect(m.fetch).not.toHaveBeenCalled();
  m.fetch.mockResolvedValueOnce(response(JSON.stringify({summary:'Brief',why:'Relevance',task:'Review options'})));
  expect((await req({ mode: 'brief', id: item.id, lens }, read)).status).toBe(200);
  expect(m.fetch.mock.calls[0][1].body).toContain(p.role);
});
it('finds calendar matches locally and separates new coverage from changed headlines', () => {
  expect(meetingMatches([{ title: 'Voice AI demo' }], [item])).toEqual([item.id]);
  expect(changes([item], [item])).toEqual([]);
  expect(changes([item], [{ ...item, title: 'Earlier' }])[0]).toMatchObject({ previous: 'Earlier' });
});
it('calculates the next weekday in the account time zone through a DST change', () => {
  const task = reminder('Weekdays', '07:00', 'America/Los_Angeles', new Date('2026-03-07T17:00:00Z'));
  expect(task.startAt).toBe('2026-03-09T14:00:00.000Z');
  expect(task.notifyEmail).toBe(false);
});
it('feedback and calendar adjust the order of picks', () => {
  const pool = [item, story(6, 'A different subject', 'PBS')];
  expect(
    rankVotes(pool, [{ key: item.id, direction: 'less', publisher: item.publisher, category: 'ai' }], [])[0],
  ).toBe(pool[1]);
  expect(rankVotes(pool, [], [pool[1].id])[0]).toBe(pool[1]);
});

it('screens and passes the previous exchange when asking a follow-up',async()=>{
  const question={action:'insight',task:'ask',id:item.id,language:'English',question:'What about the second one?'};
  const previous={question:'Which products were mentioned?',answer:'Two scheduling tools.'};
  expect((await req({...question,previous:{...previous,answer:'Election results'}})).status).toBe(422);
  expect(m.fetch).not.toHaveBeenCalled();
  m.fetch.mockResolvedValueOnce(response('The publisher only listed the name.'));
  expect((await req({...question,previous})).status).toBe(200);
  const request=JSON.parse(m.fetch.mock.calls[0][1].body);
  expect(JSON.parse(request.input).previous).toEqual(previous);
  expect(request.store).toBe(false);
});
