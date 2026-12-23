import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { POST } from '@/app/api/listen/discovery/route';

const auth = vi.hoisted(() => vi.fn());
vi.mock('@/server/auth', () => ({ requireUser: auth }));
vi.mock('@/server/health/telemetry', () => ({ healthRoute: (_: string, fn: unknown) => fn }));
const owner = crypto.randomUUID(), other = crypto.randomUUID();
const video = { id: 'sample00001', channel: 'News', title: 'AI chips', publishedAt: '2026-12-21T00:00:00Z', views: 50000, likes: 2000 };
const older = { ...video, id: 'sample00002' };
beforeAll(async () => {
  for (const id of [owner, other])
    await prisma.user.create({ data: { id, email: id + '@nexdo.test', name: 'Test', passwordHash: 'unused' } });
});
afterAll(async () => { await prisma.user.deleteMany({ where: { id: { in: [owner, other] } } }); });
function call(id: string, operation: string, fields = {}) {
  auth.mockResolvedValueOnce({ id });
  return POST(new Request('https://nexdo.test/api/listen/discovery', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'videoBookmarks', owner: id, operation, ...fields }),
  }));
}
async function list(id: string) { return (await call(id, 'list')).json(); }
it('persists across clients, merges local data once and isolates accounts and removals', async () => {
  expect((await call(owner, 'save', { video })).status).toBe(200);
  await call(owner, 'save', { video });
  expect(await list(owner)).toEqual({ owner, videos: [video] });
  expect(await list(other)).toEqual({ owner: other, videos: [] });
  await call(other, 'save', { video });
  await call(owner, 'import', { videos: [older, video] });
  expect((await list(owner)).videos).toHaveLength(2);
  await call(owner, 'remove', { videoId: video.id });
  await call(owner, 'import', { videos: [video] });
  expect((await list(owner)).videos).toEqual([older]);
  expect((await list(other)).videos).toEqual([video]);
  await call(owner, 'save', { video });
  expect((await list(owner)).videos).toHaveLength(2);
});
it('rejects owner mismatches and malformed bookmarks', async () => {
  expect((await call(other, 'remove', { owner, videoId: video.id })).status).toBe(403);
  expect((await call(owner, 'save', { video: { ...video, id: '../bad' } })).status).toBe(400);
  expect((await call(owner, 'list', { userId: other })).status).toBe(400);
});
