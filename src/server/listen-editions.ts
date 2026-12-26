import { blockedInput } from '@/lib/prompt-policy';
import type { DiscoveryItem } from '@/lib/listen-discovery';
import { prisma } from './db';
import { risingLinks } from './listen-discovery-policy';

type Edition = { id: string; completedAt: Date | null };
/** Enough for three days of every public topic, plus the custom topics in current use. */
const MAX_EDITIONS = 400;
const editions = new Map<string, readonly DiscoveryItem[]>();
// Every change to an edition's items also stamps completedAt, so an updated edition gets a new key.
const keyOf = (run: Edition) => `${run.id}:${run.completedAt?.getTime() ?? 0}`;

/** Adds each edition's items, reading and parsing only the ones this server has not already read. */
export async function editionItems<T extends Edition>(runs: T[]): Promise<Array<T & { items: DiscoveryItem[] }>> {
  const missing = runs.filter((run) => !editions.has(keyOf(run)));
  const fetched = new Map<string, readonly DiscoveryItem[]>();
  if (missing.length) {
    const rows = await prisma.listenDiscoveryRun.findMany({ where: { id: { in: missing.map((run) => run.id) } }, select: { id: true, completedAt: true, items: true } });
    for (const row of rows) {
      const items = JSON.parse(row.items) as DiscoveryItem[];
      // Screening a title gives everyone the same answer, so it is done once per edition too.
      for (const item of items) item.aiRestricted = item.aiRestricted || blockedInput(item.title);
      fetched.set(row.id, items);
      editions.set(keyOf(row), items);
    }
  }
  const result = runs.map((run) => {
    const key = keyOf(run), items = editions.get(key) ?? fetched.get(run.id) ?? [];
    // Most recently used last, so the oldest editions are dropped first.
    if (editions.delete(key)) editions.set(key, items);
    return { ...run, items: items as DiscoveryItem[] };
  });
  for (const key of editions.keys()) { if (editions.size <= MAX_EDITIONS) break; editions.delete(key); }
  return result;
}

const RISING_MS = 60_000;
let rising: { at: number; links: Promise<string[]> } | undefined;

/** What people are opening now. The same for everyone, so all launches are read at most once a minute. */
export function risingNow(now: number): Promise<string[]> {
  if (!rising || Math.abs(now - rising.at) >= RISING_MS) {
    const current = { at: now, links: prisma.listenDiscoveryLaunch.findMany({
      where: { createdAt: { gte: new Date(now - 12 * 3600000) } }, select: { itemId: true, userId: true, createdAt: true },
    }).then((opens) => risingLinks(opens, now)) };
    current.links.catch(() => { if (rising === current) rising = undefined; });
    rising = current;
  }
  return rising.links;
}

export function clearEditionCache() { editions.clear(); rising = undefined; }
