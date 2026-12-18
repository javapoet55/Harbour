import { createHash, randomUUID } from 'node:crypto';
import type { CalendarEvent, Prisma } from '@/generated/prisma';
import { prisma } from './db';
import { cancelTaskReminders } from './reminders';

// A process mutex cannot coordinate Railway replicas. Provider keys also cover
// retries after a worker dies between a successful POST and local persistence.
export function createKey(connection: string, key: string) {
  return createHash('sha256').update(JSON.stringify([connection, key])).digest('hex');
}

export async function withCalendarLease<T>(key: string, run: () => Promise<T>) {
  const owner = randomUUID();
  const expiresAt = new Date(Date.now() + 120_000);
  await prisma.calendarWriteLease.deleteMany({ where: { key, expiresAt: { lte: new Date() } } });
  try {
    await prisma.calendarWriteLease.create({ data: { key, owner, expiresAt } });
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') throw new Error('CALENDAR_WRITE_BUSY');
    throw error;
  }
  try { return await run(); }
  finally { await prisma.calendarWriteLease.deleteMany({ where: { key, owner } }); }
}

type Details = Pick<CalendarEvent, 'title' | 'notes' | 'startAt' | 'endAt'>;

// Imported task mirrors and the "add task" route use different link keys.
// Keep independent deadlines and preserve custom reminder offsets.
export async function reconcileTasks(tx: Prisma.TransactionClient, event: CalendarEvent, next: Details | null) {
  const { userId, id } = event;
  const tasks = await tx.task.findMany({ where: {
    userId, deletedAt: null, status: { notIn: ['CANCELLED', 'COMPLETED'] },
    OR: [{ calendarEventId: id }, { idempotencyKey: 'calendar-task:' + id, calendarEventId: null }],
  } });
  for (const task of tasks) {
    const where = { id: task.id, userId, updatedAt: task.updatedAt, deletedAt: null };
    const coupled = task.dueAt && +task.dueAt === +event.startAt;
    if (!next) {
      // Removing a calendar slot should leave the user's task recoverable.
      const detached = await tx.task.updateMany({ where, data: {
        calendarEventId: null, externalEventId: null, startAt: null, reminderAt: null,
        dueAt: coupled ? null : task.dueAt, status: 'INBOX',
      } });
      if (detached.count) await cancelTaskReminders(tx, userId, task.id);
      continue;
    }
    const shift = +next.startAt - +event.startAt;
    const moved = await tx.task.updateMany({ where, data: {
      title: next.title, notes: next.notes, startAt: task.startAt ? next.startAt : null,
      durationMin: Math.max(1, Math.min(1440, Math.round((+next.endAt - +next.startAt) / 60000))),
      dueAt: coupled ? next.startAt : task.dueAt,
      reminderAt: task.reminderAt && new Date(+task.reminderAt + shift),
    } });
    if (!shift || !moved.count) continue;
    const reminders = await tx.reminder.findMany({ where: {
      userId, taskId: task.id, acknowledgedAt: null, status: { in: ['SCHEDULED','RETRYING','QUEUED','DELIVERED','EXPIRED','FAILED'] },
    } });
    for (const r of reminders) {
      if (task.dueAt && !coupled && r.idempotencyKey !== task.id + ':requested') continue;
      const fireAt = new Date(+r.fireAt + shift);
      await tx.reminder.updateMany({
        where: { id: r.id, generation: r.generation, status: r.status, acknowledgedAt: null },
        data: { fireAt, generation: { increment: 1 }, status: fireAt > new Date() ? 'SCHEDULED' : 'EXPIRED' },
      });
    }
  }
}
