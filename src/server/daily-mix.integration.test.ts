import { it, expect, vi, beforeAll, afterAll } from 'vitest';
import { loadReading } from '@/app/listen/reader';
import { prisma } from './db';
import { GET, POST } from '@/app/api/listen/daily/route';
import { makeClip, MAX_STORIES } from './daily-mix';
import { currentVoiceUsage } from './voice/usage';
const m = vi.hoisted(() => ({ user: vi.fn(), fetch: vi.fn(), data: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser: m.user }));
vi.mock('@/server/listen-discovery', () => ({ discoveryData: m.data }));
vi.mock('@/server/listen-article', () => ({
  fetchArticle: async (url: string) => {
    if (url === 'https://techcrunch.com/news/financing/') throw Error('Publisher unavailable');
    return { text: 'Test story.' };
  },
}));
vi.mock('@/server/health/telemetry', () => ({
  healthRoute: (_: string, fn: unknown) => fn,
  observedFetch: m.fetch,
}));
const owner = crypto.randomUUID(),
  other = crypto.randomUUID(),
  ids = ['a', 'b', 'c', 'd', 'e'].map((v) => v.repeat(64));
const url = 'https://nexdo.test';
const post = (lineup = ids, index = 0) =>
  POST(
    new Request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids: lineup, index }),
    }),
  );
beforeAll(async () => {
  vi.stubEnv('OPENAI_API_KEY', 'mock');
  for (const id of [owner, other])
    await prisma.user.create({
      data: { id, email: id + '@nexdo.test', name: 'User', passwordHash: 'unused' },
    });
  m.user.mockResolvedValue({ id: owner, timeZone: 'UTC' });
  m.data.mockResolvedValue({
    feeds: [
      {
        items: ids.map((id) => ({
          id,
          title: 'Test',
          kind: 'article',
          publisher: 'Example',
          url: url + '/story',
        })),
      },
    ],
  });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } });
});
it('caps decoded audio and pauses at ten minutes for the full lineup', () => {
  const clip = makeClip(Array(4).fill(new Uint8Array(48000 * 35)));
  expect(clip.seconds * MAX_STORIES).toBe(600);
  expect((clip.wav.length - 44) * MAX_STORIES).toBe(600 * 48000);
  expect(() => makeClip([])).toThrow();
});
it('rejects restricted picks before locking a lineup or using a model', async () => {
  for (const item of [
    { category: 'india', title: 'Latest updates' },
    { category: 'world', title: 'Election results' },
  ]) {
    m.data.mockResolvedValueOnce({ feeds: [{ items: [{ id: ids[0], kind: 'article', ...item }] }] });
    expect((await post([ids[0]])).status).toBe(422);
  }
  expect(m.fetch).not.toHaveBeenCalled();
  expect(await prisma.dailyClip.count({ where: { userId: owner } })).toBe(0);
});
it('locks a single lineup, alternates hosts and serves private replays without extra voice usage', async () => {
  const voices: string[] = [];
  m.fetch.mockImplementation(async (endpoint: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    if (endpoint.endsWith('/responses')) {
      expect(body.instructions).toContain('American English');
      return Response.json({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [
              { type: 'output_text', text: JSON.stringify({ turns: ['Hello', 'News', 'Why?', 'Context'] }) },
            ],
          },
        ],
      });
    }
    voices.push(body.voice);
    return new Response(new Uint8Array(48000), { headers: { 'content-type': 'audio/pcm' } });
  });
  expect((await post([...ids, 'f'.repeat(64)])).status).toBe(400);
  expect((await post([ids[0], ids[0]])).status).toBe(400);
  const response = await post();
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.text).toContain('Ash — Context');
  expect(voices).toEqual(['coral', 'ash', 'coral', 'ash']);
  expect((await post([...ids].reverse())).status).toBe(409);
  expect((await post()).status).toBe(200);
  expect(m.fetch).toHaveBeenCalledTimes(5);
  expect((await currentVoiceUsage(owner, 'UTC')).usedSeconds).toBe(5);
  const audio = await GET(new Request(url + body.audio, { headers: { range: 'bytes=0-3' } }));
  expect(audio.status).toBe(206);
  expect(await audio.text()).toBe('RIFF');
  m.user.mockResolvedValueOnce({ id: other, timeZone: 'UTC' });
  expect((await GET(new Request(url + body.audio))).status).toBe(404);
  m.fetch.mockRejectedValue(new Error('offline'));
  for (let i = 0; i < 3; i++) expect((await post(ids, 1)).status).toBe(502);
  const exhausted = await post(ids, 1);
  expect(exhausted.status).toBe(409);
  expect(await exhausted.json()).toMatchObject({ owner, fallback: 'exhausted', text: 'Example. Test' });
});

it('plays the locked headline on busy, failed and spent slots without re-recording or charging replays', async () => {
  const calls = m.fetch.mock.calls.length;
  const used = (await currentVoiceUsage(owner, 'UTC')).usedSeconds;
  const where = { userId: owner, slot: 2 };
  await prisma.dailyClip.updateMany({
    where, data: { attempts: 3, lease: 'other-worker', until: new Date(Date.now() + 60000) },
  });
  const client = (index: number) => loadReading(ids[index], 'article', undefined, { ids, index });
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  try {
    network.mockResolvedValueOnce(await post(ids, 2));
    expect(await client(2)).toMatchObject({ owner, fallback: 'busy', text: 'Example. Test' });
    network.mockResolvedValueOnce(await post(ids, 1));
    expect(await client(1)).toMatchObject({ owner, fallback: 'exhausted' });
    expect(m.fetch).toHaveBeenCalledTimes(calls);
    expect((await prisma.dailyClip.findFirst({ where }))?.lease).toBe('other-worker');
    network.mockResolvedValueOnce(await post(ids, 3));
    expect(await client(3)).toMatchObject({ owner, fallback: 'failed' });
    network.mockResolvedValueOnce(await post([...ids].reverse()));
    await expect(client(0)).rejects.toThrow('already set');
    network.mockResolvedValueOnce(Response.json({error:'Forbidden',fallback:'failed'}, {status:403}));
    await expect(client(0)).rejects.toThrow('Forbidden');
    network.mockResolvedValueOnce(await post());
    expect((await client(0)).audio).toContain('/api/listen/daily');
    expect((await currentVoiceUsage(owner, 'UTC')).usedSeconds).toBe(used);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('records an independent two-host pick, replays privately and leaves Daily Mix intact', async () => {
  const pick = (id: string) =>
    POST(
      new Request(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ pick: id }),
      }),
    );
  const item = { id: ids[0], kind: 'article', category:'tech', title: 'New chips', publisher: 'Example', url: url + '/chips' };
  const feed = { feeds: [{ items: [], views: { Latest: [item] } }], saved: [] };
  m.fetch.mockReset();
  m.data.mockResolvedValue(feed);
  expect((await pick('invalid')).status).toBe(400);
  expect((await pick(ids[4])).status).toBe(409);
  m.data.mockResolvedValueOnce({ feeds: [], saved: [{ ...item, aiRestricted: true }] });
  expect((await pick(item.id)).status).toBe(422);
  expect(m.fetch).not.toHaveBeenCalled();
  const before = (await currentVoiceUsage(owner, 'UTC')).usedSeconds;
  const voices: string[] = [];
  m.fetch.mockImplementation(async (endpoint: string, init: { body: string }) => {
    const body = JSON.parse(init.body);
    if (endpoint.endsWith('/responses')) {
      expect(body.instructions).toContain('self-contained');
      expect(body.instructions).not.toContain('NexDo Daily Mix');
      return Response.json({
        status: 'completed',
        output: [
          {
            type: 'message',
            content: [
              {
                type: 'output_text',
                text: JSON.stringify({ turns: ['Chips', 'Details', 'Why?', 'Context'] }),
              },
            ],
          },
        ],
      });
    }
    voices.push(body.voice);
    return new Response(new Uint8Array(48000), { headers: { 'content-type': 'audio/pcm' } });
  });
  const result = await pick(item.id);
  expect(result.status).toBe(200);
  const body = await result.json();
  expect(voices).toEqual(['coral', 'ash', 'coral', 'ash']);
  expect(body.audio).toContain('&pick=1');
  expect((await GET(new Request(url + body.audio))).status).toBe(200);
  m.user.mockResolvedValueOnce({ id: other, timeZone: 'UTC' });
  expect((await GET(new Request(url + body.audio))).status).toBe(404);
  expect((await pick(item.id)).status).toBe(200);
  expect(m.fetch).toHaveBeenCalledTimes(5);
  expect((await currentVoiceUsage(owner, 'UTC')).usedSeconds).toBe(before + 5);
  m.user.mockResolvedValueOnce({id:other,timeZone:'UTC'});
  expect((await pick(item.id)).status).toBe(200);
  expect(m.fetch).toHaveBeenCalledTimes(5);
  const mix = await post();
  expect((await mix.json()).audio).not.toContain('&pick=1');
});

it('plays a station-only story with two AI hosts when only the headline is available', async () => {
  const id = '9'.repeat(64);
  const record = () => POST(new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ pick: id, station: true }),
  }));
  const now = new Date();
  const day = now.toISOString().slice(0,10);
  const story = {
    id, title: 'A startup expands its energy financing platform', publisher: 'TechCrunch',
    category: 'startups', kind: 'article', url: 'https://techcrunch.com/news/financing/',
    publishedAt: day, publishedTime: now.toISOString(),
  };
  const run = await prisma.listenDiscoveryRun.create({
    data: { day, category: 'startups', windowHour: 12, status: 'SUCCESS', items: JSON.stringify([story]) },
  });
  try {
    m.fetch.mockReset();
    const voices: string[] = [];
    m.fetch.mockImplementation(async (endpoint: string, init: {body:string}) => {
      const body = JSON.parse(init.body);
      if(endpoint.endsWith('/responses')){
        expect(JSON.parse(body.input).article).toBeNull();
        expect(body.instructions).toContain('only a headline');
        return Response.json({status:'completed',output:[{type:'message',content:[{
          type:'output_text',text:JSON.stringify({turns:['Only a headline is available.','TechCrunch reports expansion.','What else?','No other details are confirmed.']})
        }]}]});
      }
      voices.push(body.voice);
      return new Response(new Uint8Array(48000),{headers:{'content-type':'audio/pcm'}});
    });
    const result = await record();
    expect(result.status).toBe(200);
    const clip = await result.json();
    expect(clip.audio).toContain('&pick=1');
    expect(clip.text).toContain('Coral — Only a headline');
    expect(voices).toEqual(['coral','ash','coral','ash']);
    expect((await record()).status).toBe(200);
    expect(m.fetch).toHaveBeenCalledTimes(5);
  } finally {
    await prisma.listenDiscoveryRun.delete({where:{id:run.id}});
  }
});
