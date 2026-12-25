import type { Prisma } from '@/generated/prisma';

// Compare resolved instants, never raw phrases like "tomorrow at three".
// Keep names, numbers, negation and word order. Avoid fuzzy substring matches.
export function sameVoiceTitle(a: string, b: string) {
  function key(value: string) {
    const plain = value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ').trim();
    const core = plain.replace(/^(?:please )?(?:schedule|book|add|create|set up) (?:an? |the )?/, '')
      .replace(/^an? /, '').replace(/ appointment$/, '').replace(/^appointment (?:for |with )?/, '')
      .replace(/\bhair cut\b/g, 'haircut').replace(/\bdentist visit\b/g, 'dentist');
    return core || plain;
  }
  return !!key(a) && key(a) === key(b);
}

export async function existingVoiceItem(db: Prisma.TransactionClient, userId: string, title: string,
  start: Date | null, projectId?: string | null, event = false, replayKey?: string) {
  const minute = start && Math.floor(+start / 60000) * 60000;
  const startAt = minute == null ? null : { gte: new Date(minute), lt: new Date(minute + 60000) };
  if (event && startAt) {
    const rows = await db.calendarEvent.findMany({
      where: { userId, deletedAt: null, startAt, completedAt: null },
      select: { title: true, syncKey: true },
    });
    return rows.some(row => row.syncKey !== replayKey && sameVoiceTitle(row.title, title));
  }
  const tasks = await db.task.findMany({
    where: { userId, deletedAt: null, startAt, projectId: projectId ?? null, kind: 'TASK',
      status: { notIn: ['CANCELLED', 'COMPLETED'] },
      ...(!start ? { createdAt: { gte: new Date(Date.now() - 120000) }, dueAt: null } : {}) },
    select: { title: true, idempotencyKey: true },
  });
  return tasks.some(row => (!replayKey || row.idempotencyKey !== replayKey) && sameVoiceTitle(row.title, title));
}

// Serialize only the final check and insert. No external calls under the lock.
// SQLite fixtures already serialize write transactions. PostgreSQL locks the
// owning account across replicas, including competing Ask AI confirmations.
export async function lockVoiceWrites(tx: Prisma.TransactionClient, userId: string) {
  if (!process.env.HARBOR_DATABASE_URL?.startsWith('file:')) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`;
  }
}
