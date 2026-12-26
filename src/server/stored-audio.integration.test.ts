import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
const user = vi.hoisted(() => ({ id: '', timeZone: 'UTC' }));
vi.mock('@/server/auth', () => ({ requireUser: vi.fn(async () => user) }));
import { prisma } from './db';
import { GET as podcast } from '@/app/api/listen/route';
import { GET as daily } from '@/app/api/listen/daily/route';

// Every byte value, sizes around and above the 512 KB read size.
const sound = (size: number, seed: number) => Uint8Array.from({ length: size }, (_, i) => (i * 31 + seed + (i >> 8)) & 255);
const parts = [sound(700_000, 1), sound(3, 2), sound(524_288, 3)];
const whole = Buffer.concat(parts);
const story = createHash('sha256').update('story').digest('hex');
const day = new Date().toISOString().slice(0, 10);
let episode = ''; let other = ''; let unfinished = '';
beforeAll(async () => {
  user.id = (await prisma.user.create({ data: { email: `${randomUUID()}@stored-audio.test`, name: 'Audio', passwordHash: '', timeZone: 'UTC' } })).id;
  other = (await prisma.user.create({ data: { email: `${randomUUID()}@stored-audio.test`, name: 'Other', passwordHash: '' } })).id;
  const create = (userId: string, audio: Array<Uint8Array | null>) => prisma.listenEpisode.create({ data: {
    userId, requestId: randomUUID(), title: 'Episode', language: 'English', format: 'Single narrator', minutes: 2,
    parts: { create: audio.map((bytes, sequence) => ({ sequence, speaker: 'A', words: 'x', page: 1, audio: bytes && new Uint8Array(bytes), ready: !!bytes })) },
  } });
  episode = (await create(user.id, parts)).id;
  unfinished = (await create(user.id, [parts[1], null])).id;
  await prisma.dailyClip.create({ data: { userId: user.id, day, slot: 0, story, details: '{}', transcript: 'x', wav: new Uint8Array(parts[0]) } });
});
afterAll(async () => { await prisma.user.deleteMany({ where: { id: { in: [user.id, other] } } }); });
const get = (id: string, range?: string) => podcast(new Request(`http://localhost/api/listen?audio=${id}`, { headers: range ? { range } : {} }));
const body = async (response: Response) => Buffer.from(await response.arrayBuffer());

it('serves a whole episode byte for byte', async () => {
  const response = await get(episode);
  expect(response.status).toBe(200);
  expect(Object.fromEntries(response.headers)).toMatchObject({
    'content-type': 'audio/mpeg', 'accept-ranges': 'bytes', 'cache-control': 'private, no-store',
    'content-length': String(whole.length), 'content-disposition': `inline; filename="NexDo-${episode}.mp3"`,
  });
  expect((await body(response)).equals(whole)).toBe(true);
});

it.each([['0-', 0, whole.length - 1], ['0-1', 0, 1], ['699999-700004', 699_999, 700_004], ['700001-700001', 700_001, 700_001],
  ['1000000-99999999', 1_000_000, whole.length - 1]])('serves bytes=%s, across parts', async (range, start, end) => {
  const response = await get(episode, `bytes=${range}`);
  expect(response.status).toBe(206);
  expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end}/${whole.length}`);
  expect(response.headers.get('content-length')).toBe(String(end - start + 1));
  expect((await body(response)).equals(whole.subarray(start, end + 1))).toBe(true);
});

it('refuses an unusable range', async () => {
  for (const range of [`bytes=${whole.length}-`, 'bytes=9-3', 'bytes=-5', 'items=0-1']) {
    const response = await get(episode, range);
    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe(`bytes */${whole.length}`);
  }
});

it('stops reading when the player stops listening', async () => {
  const query = prisma.$queryRaw; const reads = vi.fn();
  prisma.$queryRaw = ((...args: Parameters<typeof query>) => { reads(); return query.apply(prisma, args); }) as never;
  try {
    const reader = (await get(episode, 'bytes=0-')).body!.getReader();
    await reader.read(); await reader.cancel();
    expect(reads.mock.calls.length).toBeLessThanOrEqual(3); // Sizes, the first piece and at most one ahead of four.
  } finally { prisma.$queryRaw = query; }
});

it('keeps other people’s and unfinished episodes unavailable', async () => {
  expect((await get(unfinished)).status).toBe(409);
  const owner = user.id; user.id = other;
  try {
    expect((await get(episode)).status).toBe(404);
    expect((await daily(new Request(`http://localhost/api/listen/daily?day=${day}&story=${story}`))).status).toBe(404);
  } finally { user.id = owner; }
});

it('serves a daily clip whole and by range', async () => {
  const url = `http://localhost/api/listen/daily?day=${day}&story=${story}`;
  const full = await daily(new Request(url));
  expect(full.headers.get('content-type')).toBe('audio/wav');
  expect((await body(full)).equals(Buffer.from(parts[0]))).toBe(true);
  const some = await daily(new Request(url, { headers: { range: 'bytes=44-600000' } }));
  expect(some.status).toBe(206);
  expect((await body(some)).equals(Buffer.from(parts[0]).subarray(44, 600_001))).toBe(true);
  expect((await daily(new Request(`${url}&pick=1`))).status).toBe(404);
});
