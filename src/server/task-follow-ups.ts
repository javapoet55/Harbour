import { after } from 'next/server';
import { prisma } from './db';
import { pushTaskToExternal } from './calendar-sync';
import { generateReplanProposal } from './replanner';
import { log } from '@/lib/logger';
import { inc } from '@/lib/metrics';

// Work that follows a saved task change: writing it to a connected calendar and refreshing the replan
// proposal. Neither changes what the person just saved, so the response does not wait for them. Each is
// saved as a row first; it runs straight after the response, and the worker's tick retries what failed
// or was cut off by a restart.

const LEASE_MS = 150_000;
const MAX_ATTEMPTS = 8;
// Retrying cannot fix these: the calendar link or its write permission needs the user.
const PERMANENT = new Set(['CALENDAR_LINK_UNRESOLVED', 'CALENDAR_WRITE_DISABLED']);
const push = (taskId: string) => `push:${taskId}`;
const replan = (userId: string) => `replan:${userId}`;

async function perform(key: string, userId: string) {
  if (key.startsWith('push:')) await pushTaskToExternal(userId, key.slice(5));
  else await generateReplanProposal(userId);
}

function failed(key: string, error: unknown, attempts: number, retrying: boolean) {
  inc(retrying ? 'task_follow_up_retry' : 'task_follow_up_dropped');
  log(retrying ? 'warn' : 'error', 'task.follow_up_failed', {
    kind: key.split(':')[0], attempts, retrying, reason: error instanceof Error && PERMANENT.has(error.message) ? error.message : 'REQUEST_FAILED',
  });
}

/** Runs one saved follow-up unless another process holds it. Never throws for a failed follow-up. */
export async function runTaskFollowUp(key: string, now = () => new Date()): Promise<'done' | 'failed' | 'busy'> {
  for (;;) {
    const started = now();
    const lease = new Date(+started + LEASE_MS);
    const claimed = await prisma.taskFollowUp.updateMany({
      where: { key, runAfter: { lte: started }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: started } }] },
      data: { leaseUntil: lease },
    });
    if (!claimed.count) return 'busy';
    const row = await prisma.taskFollowUp.findUnique({ where: { key } });
    if (!row) return 'done';
    const mine = { key, leaseUntil: lease };
    try {
      await perform(key, row.userId);
    } catch (error) {
      const attempts = row.attempts + 1;
      const retrying = attempts < MAX_ATTEMPTS && !(error instanceof Error && PERMANENT.has(error.message));
      failed(key, error, attempts, retrying);
      if (!retrying) await prisma.taskFollowUp.deleteMany({ where: { ...mine, revision: row.revision } });
      // A newer change keeps its own schedule; this only backs off the version that failed.
      else await prisma.taskFollowUp.updateMany({
        where: { ...mine, revision: row.revision },
        data: { attempts, leaseUntil: null, runAfter: new Date(+now() + Math.min(60, 2 ** (attempts - 1)) * 60_000) },
      });
      await prisma.taskFollowUp.updateMany({ where: mine, data: { leaseUntil: null } });
      return 'failed';
    }
    const finished = await prisma.taskFollowUp.deleteMany({ where: { ...mine, revision: row.revision } });
    if (finished.count) return 'done';
    // Changed again while running: release it and run the newer version.
    const released = await prisma.taskFollowUp.updateMany({ where: mine, data: { leaseUntil: null } });
    if (!released.count) return 'done';
  }
}

/**
 * Saves the follow-ups of a task change and runs them after the response. Outside a request (scripts,
 * tests) there is no response to wait for, so they finish before this returns. Never throws: the task
 * itself is already saved.
 */
export async function followUpTaskChange(userId: string, change: { push?: string[]; replan?: boolean }) {
  // Calendar writes go first: the proposal reads the blocks and task versions they leave behind.
  const keys = [...(change.push ?? []).map(push), ...(change.replan === false ? [] : [replan(userId)])];
  let saved = true;
  try {
    const now = new Date();
    for (const key of keys) await prisma.taskFollowUp.upsert({
      where: { key },
      create: { key, userId, runAfter: now },
      update: { revision: { increment: 1 }, attempts: 0, runAfter: now },
    });
  } catch {
    saved = false;
    log('error', 'task.follow_up_not_saved', { count: keys.length });
  }
  const run = async () => {
    for (const key of keys) {
      try {
        if (saved) await runTaskFollowUp(key);
        else await perform(key, userId);
      } catch (error) { failed(key, error, 1, saved); }
    }
  };
  try { after(run); } catch { await run(); }
}

/** Retries follow-ups that are due, for `userIds` or everyone. Stops starting new ones once the time budget is spent. */
export async function runDueTaskFollowUps({ limit = 200, concurrency = 4, budgetMs = 20_000, userIds }: { limit?: number; concurrency?: number; budgetMs?: number; userIds?: string[] } = {}) {
  const started = Date.now();
  const now = new Date();
  const due = await prisma.taskFollowUp.findMany({
    where: { ...(userIds ? { userId: { in: userIds } } : {}), runAfter: { lte: now }, OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
    orderBy: { runAfter: 'asc' }, take: limit, select: { key: true },
  });
  const counts = { done: 0, failed: 0, busy: 0 };
  const runAll = async (keys: string[]) => {
    const queue = [...keys];
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (let key = queue.shift(); key && Date.now() - started < budgetMs; key = queue.shift()) {
        try { counts[await runTaskFollowUp(key)]++; } catch { counts.failed++; }
      }
    }));
  };
  await runAll(due.map((row) => row.key).filter((key) => key.startsWith('push:')));
  await runAll(due.map((row) => row.key).filter((key) => !key.startsWith('push:')));
  return { due: due.length, ...counts };
}
