import { prisma } from './db';
import { syncConnection } from './calendar-sync';
import { generateReplanProposal } from './replanner';

const PAGE = 60;
const CONCURRENCY = 6;
const OPEN = ['INBOX', 'PLANNED', 'IN_PROGRESS'];

type Result = Record<string, unknown> & { id: string; userId: string };
type Due = { id: string; userId: string; syncAttemptedAt: Date | null; updatedAt: Date };

/** One calendar, with any failure reported rather than thrown. `changed` is how many rows it wrote. */
export async function syncOne(connection: { id: string; userId: string }): Promise<{ result: Result; changed: number }> {
  const { id, userId } = connection;
  try {
    const { changed, ...counts } = await syncConnection(userId, id);
    return { result: { id, userId, ...counts }, changed };
  } catch (error) {
    return { result: { id, userId, error: error instanceof Error ? error.message : 'Sync failed' }, changed: 0 };
  }
}

export async function replanSummary(userId: string) {
  const replan = await generateReplanProposal(userId);
  return { userId, changes: replan.moves.length, risks: replan.risks.length };
}

/**
 * Whether a proposal can have changed since `since` with no calendar change: a new day moved the planning
 * window, a scheduled task's start went by without it being finished, or a proposed slot has gone by.
 */
export async function replanDueByTime(userId: string, since: Date | null, now: Date) {
  if (!since) return true;
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { timeZone: true } });
  const day = (date: Date) => date.toLocaleDateString('en-CA', { timeZone: user?.timeZone || 'UTC' });
  if (day(since) !== day(now)) return true;
  const pending = await prisma.assistantAction.findFirst({
    where: { userId, intent: 'CONTINUOUS_REPLAN', executed: false }, orderBy: { createdAt: 'desc' }, select: { payloadJson: true },
  });
  if (pending) {
    try {
      const { moves } = JSON.parse(pending.payloadJson) as { moves: Array<{ toStartAt: string }> };
      if (moves.some((move) => +new Date(move.toStartAt) <= +now)) return true;
    } catch { return true; }
  }
  return await prisma.task.count({
    where: { userId, deletedAt: null, status: { in: OPEN }, startAt: { gte: since, lt: now } },
  }) > 0;
}

/**
 * The scheduled sync. Takes calendars not attempted since `before`, longest-waiting first, a few people
 * at a time, and stops taking more once the time budget is spent. `remaining` tells the worker to call
 * again; anything still waiting when it gives up is first in line on the next run. `userIds` limits the
 * run to those accounts.
 */
export async function syncDueConnections({ before, budgetMs, userIds }: { before: Date; budgetMs: number; userIds?: string[] }) {
  const started = Date.now();
  const spent = () => Date.now() - started >= budgetMs;
  const due = { ...(userIds ? { userId: { in: userIds } } : {}), OR: [{ syncAttemptedAt: null }, { syncAttemptedAt: { lt: before } }] };
  const results: Result[] = [];
  const replans: Array<{ userId: string; changes: number; risks: number }> = [];
  const skipped = new Set<string>();

  const syncUser = async (userId: string, connections: Due[]) => {
    let changed = 0;
    let since: Date | null | undefined;
    for (const connection of connections) {
      if (spent()) break;
      // One worker takes each calendar. updatedAt is that calendar's sync version, so it is matched and
      // left as it was: taking a turn must neither look like a newer sync nor undo one.
      const claimed = await prisma.calendarConnection.updateMany({
        where: { id: connection.id, updatedAt: connection.updatedAt, ...due },
        data: { syncAttemptedAt: new Date(), updatedAt: connection.updatedAt },
      });
      if (!claimed.count) { skipped.add(connection.id); continue; }
      const previous = connection.syncAttemptedAt;
      since = since === undefined ? previous : since && previous ? new Date(Math.min(+since, +previous)) : null;
      const outcome = await syncOne(connection);
      results.push(outcome.result);
      changed += outcome.changed;
    }
    if (since !== undefined && (changed || await replanDueByTime(userId, since, new Date()))) replans.push(await replanSummary(userId));
  };

  while (!spent()) {
    const page: Due[] = await prisma.calendarConnection.findMany({
      where: { ...due, id: { notIn: [...skipped] } },
      orderBy: [{ syncAttemptedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }], take: PAGE,
      select: { id: true, userId: true, syncAttemptedAt: true, updatedAt: true },
    });
    if (!page.length) break;
    const users = new Map<string, Due[]>();
    for (const connection of page) users.set(connection.userId, [...(users.get(connection.userId) ?? []), connection]);
    const queue = [...users];
    await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
      for (let next = queue.shift(); next && !spent(); next = queue.shift()) {
        // One person's failure must not end the run for everyone after them.
        try { await syncUser(...next); } catch { for (const { id } of next[1]) skipped.add(id); }
      }
    }));
  }
  const remaining = await prisma.calendarConnection.count({ where: { ...due, id: { notIn: [...skipped] } } }) > 0;
  return { results, replans, remaining };
}
