import { it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { prisma } from './db';
import { GET, POST } from '@/app/api/listen/route';
import { languages, type Episode } from '@/lib/listen';
const mocks = vi.hoisted(() => ({ user: vi.fn(), fetch: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser: mocks.user }));
vi.mock('@/server/health/telemetry', () => ({
  healthRoute: (_: string, h: unknown) => h,
  observedFetch: mocks.fetch,
}));
vi.mock('./listen-article', async original => ({
  ...await original<typeof import('./listen-article')>(),
  fetchArticle: async (url: string) => ({url, title: 'Learning', text: 'A study plan'}),
}));
const owner = crypto.randomUUID();
const endpoint = 'https://nexdo.test/api/listen';
function upload(language = 'Tamil', pdf?: string, requestId = crypto.randomUUID()) {
  const form = new FormData();
  if (!pdf) form.set('url', 'https://example.com/article');
  else form.set('pdf', new File([pdf], 'book.pdf', { type: 'application/pdf' }));
  for (const [k, v] of Object.entries({
    requestId,
    language,
    minutes: '2',
    focus: '',
    depth: 'Balanced',
    format: 'Two-host podcast',
  }))
    form.set(k, v);
  return POST(new Request(endpoint, { method: 'POST', body: form }));
}
const change = (id: string, action = 'next') =>
  POST(new Request(endpoint, { method: 'POST', body: JSON.stringify({ id, action, position: 5 }) }));
const clip = (id: string, range = '') =>
  GET(new Request(endpoint + '?audio=' + id, { headers: range ? { Range: range } : {} }));
const script = () =>
  Response.json({
    status: 'completed',
    output: [
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: JSON.stringify({
              title: 'Sample',
              parts: [
                { speaker: 'A', words: 'One', page: 1 },
                { speaker: 'B', words: 'Two', page: 2 },
              ],
            }),
          },
        ],
      },
    ],
  });
const sound = () => new Response(new Uint8Array(16000), { headers: { 'Content-Type': 'audio/mpeg' } });
beforeAll(async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test');
  await prisma.user.create({
    data: { id: owner, email: owner + '@nexdo.test', name: 'Test', passwordHash: 'unused' },
  });
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await prisma.user.delete({ where: { id: owner } });
});
beforeEach(async () => {
  mocks.user.mockReset().mockResolvedValue({ id: owner, timeZone: 'UTC' });
  mocks.fetch
    .mockReset()
    .mockImplementation(async (url: string) => (url.endsWith('responses') ? script() : sound()));
  await prisma.aiDailyUsage.deleteMany({ where: { userId: owner } });
});
it.each(languages)('sends article text and requests %s speech with separate hosts', async (language) => {
  const requestId = crypto.randomUUID();
  const e: Episode = await (await upload(language, undefined, requestId)).json();
  expect((await (await upload(language, undefined, requestId)).json()).id).toBe(e.id);
  expect(JSON.parse(mocks.fetch.mock.calls[0][1].body).instructions).toContain(language);
  expect((await clip(e.id)).status).toBe(409);
  for (let i = 0; i < 2; i++) expect((await change(e.id)).status).toBe(200);
  await change(e.id);
  expect(mocks.fetch.mock.calls.slice(1).map((c) => JSON.parse(c[1].body).voice)).toEqual(['coral', 'ash']);
  expect((await (await clip(e.id)).arrayBuffer()).byteLength).toBe(32000);
  expect((await clip(e.id, 'bytes=15999-16001')).headers.get('Content-Range')).toBe('bytes 15999-16001/32000');
  expect((await clip(e.id, 'bytes=40000-')).status).toBe(416);
  await change(e.id, 'progress');
  expect((await (await GET(new Request(endpoint))).json()).find((x: Episode) => x.id === e.id).position).toBe(5);
  await change(e.id, 'delete');
  expect(await prisma.listenPart.count({ where: { episodeId: e.id } })).toBe(0);
});
it('isolates library, writes and audio by owner', async () => {
  const e = await (await upload()).json();
  mocks.user.mockResolvedValue({ id: 'someone-else', timeZone: 'UTC' });
  for (const action of ['progress', 'delete', 'next']) expect((await change(e.id, action)).status).toBe(404);
  expect((await clip(e.id)).status).toBe(404);
  expect(await (await GET(new Request(endpoint))).json()).toEqual([]);
});
it('resumes after speech failure without regenerating earlier sections', async () => {
  const e = await (await upload()).json();
  await change(e.id);
  mocks.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await change(e.id)).status).toBe(502);
  expect((await (await change(e.id)).json()).parts.every((p: { ready: boolean }) => p.ready)).toBe(true);
  expect(mocks.fetch.mock.calls.map((c) => JSON.parse(c[1].body).voice)).toEqual([
    undefined,
    'coral',
    'ash',
    'ash',
  ]);
});
it('rejects bad PDFs and unsupported settings before provider access', async () => {
  expect((await upload('Hindi', 'fake')).status).toBe(400);
  expect((await upload('German')).status).toBe(400);
  expect(mocks.fetch).not.toHaveBeenCalled();
});
it('blocks usage beyond the daily limit', async () => {
  for (let i = 0; i < 3; i++) expect((await upload()).status).toBe(200);
  expect((await upload()).status).toBe(429);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
});
it('does not start speech twice while a section is leased', async () => {
  const e = await (await upload()).json();
  await prisma.listenPart.updateMany({
    where: { episodeId: e.id, sequence: 0 },
    data: { lease: 'held', until: new Date(Date.now() + 90000) },
  });
  expect((await change(e.id)).status).toBe(409);
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
  await prisma.listenPart.updateMany({ where: { episodeId: e.id, sequence: 0 }, data: { until: new Date(0) } });
  expect((await change(e.id)).status).toBe(200);
});
it('honors voice settings before sending article text', async () => {
  mocks.user.mockResolvedValue({ id: owner, timeZone: 'UTC', preference: { voiceEnabled: false } });
  expect((await upload()).status).toBe(403);
  expect(mocks.fetch).not.toHaveBeenCalled();
});
