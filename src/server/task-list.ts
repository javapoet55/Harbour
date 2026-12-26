import { createHash } from 'node:crypto';
import { Prisma } from '@/generated/prisma';
import { prisma } from './db';
import { userDigest } from './user-digest';

/** What every task in the list carries. A saved task is answered in the same shape, so no client reloads the list for it. */
export const taskListInclude = { subtasks: true, category: true, project: true, recurrence: true, tags: { include: { tag: true } } } satisfies Prisma.TaskInclude;

const listed = (userId: string, id: string) => prisma.task.findFirst({ where: { id, userId }, include: taskListInclude });

/**
 * The answer to a saved change: the task exactly as the list would show it, plus the next occurrence that
 * completing a repeating task created. `full` tells the client it has nothing left to reload. The change is
 * already saved, so if reading it back fails the client still gets the plain task, and reloads as before.
 */
export async function savedTask<T extends { id: string }>(userId: string, task: T, nextId?: string) {
  try {
    const [full, next] = await Promise.all([listed(userId, task.id), nextId ? listed(userId, nextId) : null]);
    if (full && (!nextId || next)) return { task: full, full: true as const, ...(next ? { next } : {}) };
  } catch { /* Answer with what the save returned. */ }
  return { task };
}

/** Finished work. It only grows, so it is sent apart from what is still open. */
export const FINISHED = ['COMPLETED', 'CANCELLED'];
export const HISTORY_PAGE = 500;

/**
 * Tells a client whether the history it already holds is still right: how much there is, when it last
 * changed, and whether a folder, category or tag it shows was renamed.
 */
export async function taskHistoryState(userId: string) {
  const mine = Prisma.sql`"userId" = ${userId}`;
  const [found, labels] = await Promise.all([
    prisma.task.aggregate({ where: { userId, deletedAt: null, status: { in: FINISHED } }, _count: { _all: true }, _max: { updatedAt: true } }),
    userDigest(prisma, [
      { table: 'Project', columns: ['id', 'name', 'color', 'deletedAt'], where: mine },
      { table: 'Category', columns: ['id', 'name', 'kind'], where: mine },
      { table: 'Tag', columns: ['id', 'name'], where: mine },
    ]),
  ]);
  return { total: found._count._all, latest: found._max.updatedAt?.toISOString() ?? null,
    // Tied to the account, so a client never applies one account's history to another.
    labels: createHash('sha256').update(`${userId}:${labels}`).digest('hex').slice(0, 16) };
}

const cursorPattern = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)_([A-Za-z0-9_-]{1,64})$/;

/** One page of finished tasks, most recently changed first. Null for a malformed request. */
export async function taskHistoryPage(userId: string, params: URLSearchParams) {
  const limit = Number(params.get('limit') ?? HISTORY_PAGE), since = params.get('since'), cursor = params.get('cursor');
  if (!Number.isInteger(limit) || limit < 1 || limit > HISTORY_PAGE) return null;
  if (since !== null && !Number.isFinite(Date.parse(since))) return null;
  const position = cursor === null ? null : cursorPattern.exec(cursor);
  if (cursor !== null && (!position || !Number.isFinite(Date.parse(position[1])))) return null;
  const at = position && new Date(position[1]);
  // Read before the rows: a change made in between is noticed by the next check rather than missed.
  const history = await taskHistoryState(userId);
  const rows = await prisma.task.findMany({
    where: {
      userId, deletedAt: null, status: { in: FINISHED },
      ...(since === null ? {} : { updatedAt: { gte: new Date(since) } }),
      ...(at ? { OR: [{ updatedAt: { lt: at } }, { updatedAt: at, id: { lt: position[2] } }] } : {}),
    },
    include: taskListInclude, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: limit + 1,
  });
  const tasks = rows.slice(0, limit), last = tasks.at(-1);
  return { tasks, nextCursor: rows.length > limit && last ? `${last.updatedAt.toISOString()}_${last.id}` : null, history };
}
