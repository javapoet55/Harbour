import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { DiscoveryItem } from '@/lib/listen-discovery';
import { prisma } from './db';
import { clearEditionCache, editionItems, risingNow } from './listen-editions';

const category = 'editions-' + randomUUID();
const story = (title: string) => ({ id: title, title, category, url: 'https://example.com/' + title, kind: 'article' }) as unknown as DiscoveryItem;
const runs = () => prisma.listenDiscoveryRun.findMany({ where: { category }, select: { id: true, completedAt: true } });
// Prisma's model methods live behind a proxy, so the spy has to be told to call the real one.
const findRuns = prisma.listenDiscoveryRun.findMany.bind(prisma.listenDiscoveryRun), findLaunches = prisma.listenDiscoveryLaunch.findMany.bind(prisma.listenDiscoveryLaunch);
beforeEach(clearEditionCache);
afterAll(() => prisma.listenDiscoveryRun.deleteMany({ where: { category } }));

it('reads an edition once for everyone, and again only after it changes', async () => {
  const run = await prisma.listenDiscoveryRun.create({ data: { day: '2026-12-26', category, status: 'SUCCESS', items: JSON.stringify([story('Quarterly results are in')]), completedAt: new Date(1000) } });
  const read = vi.spyOn(prisma.listenDiscoveryRun, 'findMany').mockImplementation(findRuns as never);
  try {
    const found = await runs();
    read.mockClear();
    expect((await editionItems(found))[0].items.map((item) => item.title)).toEqual(['Quarterly results are in']);
    await editionItems(found);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockClear();
    await prisma.listenDiscoveryRun.update({ where: { id: run.id }, data: { items: JSON.stringify([story('A newer headline today')]), completedAt: new Date(2000) } });
    expect((await editionItems(await runs()))[0].items.map((item) => item.title)).toEqual(['A newer headline today']);
  } finally { read.mockRestore(); }
});

it('counts launches once a minute rather than for every view', async () => {
  const read = vi.spyOn(prisma.listenDiscoveryLaunch, 'findMany').mockImplementation(findLaunches as never);
  try {
    const now = Date.now();
    await Promise.all([risingNow(now), risingNow(now + 1000), risingNow(now + 59_000)]);
    expect(read).toHaveBeenCalledTimes(1);
    await risingNow(now + 61_000);
    expect(read).toHaveBeenCalledTimes(2);
    clearEditionCache();
    read.mockImplementationOnce((() => Promise.reject(new Error('offline'))) as never);
    await expect(risingNow(now)).rejects.toThrow('offline');
    await risingNow(now); // A failure is not remembered.
    expect(read).toHaveBeenCalledTimes(4);
  } finally { read.mockRestore(); }
});
