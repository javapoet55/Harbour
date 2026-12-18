import { prisma } from './db';
import { calendarProviderFor, isCalendarAuthFailure, isCalendarListAuthFailure } from '@/providers/calendar';
import { creationKey, withCalendarWrite } from './calendar-write';
import { cancelTaskReminders } from './reminders';
import type { CalendarWrite } from '@/providers/types';
import type { CalendarConnection, CalendarEvent, Prisma, Task } from '@/generated/prisma';
import type { CalendarPushResult } from '@/lib/calendar-push';
import { log } from '@/lib/logger';

// Calendar rows are written this many at a time, each batch in its own short transaction.
export const SYNC_WRITE_BATCH = 100;
// Headroom for a slow database; a batch normally takes well under a second.
const SYNC_TRANSACTION_TIMEOUT_MS = 30_000;

// The same transaction updates the calendar, task and reminder generations. An external
// deletion removes the time block, not the user's unfinished work or completion history.
async function reconcileTask(tx: Prisma.TransactionClient, task: Task, event: CalendarWrite | null) {
  const { userId, id } = task;
  const where = {
    id,
    userId,
    updatedAt: task.updatedAt,
    calendarEventId: task.calendarEventId,
    externalEventId: task.externalEventId,
  };
  const active = !task.deletedAt && !['COMPLETED', 'CANCELLED'].includes(task.status);
  if (!active && event) return;
  const delta = event && task.startAt ? +event.startAt - +task.startAt : 0;
  const move = (date: Date | null) => date && new Date(+date + delta);
  const changed = await tx.task.updateMany({
    where,
    data: event
      ? {
          title: event.title,
          notes: event.notes ?? task.notes,
          startAt: event.startAt,
          durationMin: Math.max(1, Math.round((+event.endAt - +event.startAt) / 60000)),
          dueAt: move(task.dueAt),
          reminderAt: move(task.reminderAt),
        }
      : {
          externalEventId: null,
          calendarEventId: null,
          ...(active ? { startAt: null, reminderAt: null, status: 'INBOX' } : {}),
        },
  });
  if (!changed.count) throw new Error('CALENDAR_SYNC_STALE');
  if (!active || (event && !delta)) return;
  await tx.reminderCall.updateMany({ where: { userId, taskId: id, status: 'QUEUED' }, data: { status: 'CANCELLED' } });
  if (!event) {
    await cancelTaskReminders(tx, userId, id);
    return;
  }
  const reminders = await tx.reminder.findMany({ where: { userId, taskId: id, status: { not: 'CANCELLED' } } });
  for (const reminder of reminders) {
    const fireAt = new Date(+reminder.fireAt + delta);
    await tx.reminder.updateMany({
      where: { id: reminder.id, generation: reminder.generation, status: { not: 'CANCELLED' } },
      data: { fireAt, generation: { increment: 1 }, status: +fireAt < Date.now() ? 'EXPIRED' : 'SCHEDULED' },
    });
  }
}

export async function syncConnection(userId: string, connectionId: string) {
  const connection = await prisma.calendarConnection.findFirst({ where: { id: connectionId, userId } });
  if (!connection) throw new Error('NOT_FOUND');
  let provider;
  try {
    provider = await calendarProviderFor(connection);
  } catch (error) {
    // A revoked or missing grant needs reconnecting, so the app shows "Needs reconnecting". Transient
    // failures (network, timeout, 5xx, rate limit) leave the status alone and are retried next sync.
    if (isCalendarAuthFailure(error))
      await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'error' } });
    throw error;
  }
  // Obtaining the adapter can refresh credentials and advance updatedAt.
  const syncVersion = await prisma.calendarConnection.findUniqueOrThrow({ where: { id: connection.id } });
  const from = new Date(Date.now() - 30 * 86400000);
  const to = new Date(Date.now() + 365 * 86400000);
  // Capture the baseline before fetching: a row pushed during the listing isn't missing from it.
  const previous = await prisma.calendarEvent.findMany({ where: { userId, connectionId: connection.id } });
  const byKey = new Map(previous.map((event) => [event.syncKey, event]));
  const originals = await prisma.calendarEvent.findMany({
    where: { userId, pushedConnectionId: connection.id, pushedExternalId: { not: null } },
  });
  const pushed = new Map(originals.map((row) => [row.pushedExternalId, row]));
  let result;
  let fullSnapshot = !syncVersion.syncToken;
  // Only a lost sign-in or a missing calendar (404: deleted or unshared) marks the connection for
  // reconnecting; anything else (network, timeout, 5xx, 429, a rate-limit 403) leaves status and
  // lastSyncedAt as they were and is retried on the next sync.
  const failed = async (error: unknown) => {
    if (isCalendarListAuthFailure(error))
      await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'error' } });
    return error;
  };
  try {
    result = await provider.list(from, to, syncVersion.syncToken);
  } catch (error) {
    if ((error as { status?: number }).status !== 410) throw await failed(error);
    fullSnapshot = true;
    try {
      result = await provider.list(from, to, null);
    } catch (retryError) {
      throw await failed(retryError);
    }
  }
  if (
    result.events.some(
      (event) =>
        !event.externalId ||
        (!event.deleted && (!Number.isFinite(+event.startAt) || !Number.isFinite(+event.endAt) || event.endAt <= event.startAt)),
    )
  ) {
    await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'error' } });
    throw new Error('INVALID_CALENDAR_DATA');
  }
  const lastSyncedAt = new Date();
  // Claim this snapshot before changing rows. A slower request cannot overwrite a newer sync. The claim
  // moves only updatedAt: the sync token and lastSyncedAt are saved after every row is written, so a
  // sync that fails part way is listed again from the same token next time.
  const version = new Date(Math.max(+lastSyncedAt, +syncVersion.updatedAt + 1));
  const claimed = await prisma.calendarConnection.updateMany({
    where: { id: connection.id, userId, updatedAt: syncVersion.updatedAt },
    data: { updatedAt: version },
  });
  if (claimed.count !== 1) throw new Error('CALENDAR_SYNC_STALE');
  const removed = new Set(
    (
      await prisma.calendarEvent.findMany({
        where: { userId, removedSyncKey: { startsWith: connection.id + ':' } },
        select: { removedSyncKey: true },
      })
    ).map((row) => row.removedSyncKey),
  );
  const linked = await prisma.task.findMany({ where: { userId, externalEventId: { not: null } } });
  const tasks = new Map(linked.filter((t) => t.calendarEventId).map((t) => [t.calendarEventId, t]));
  // Older tasks only stored the provider id. Resolve it only if unique across this user's calendars.
  for (const task of linked) {
    if (task.calendarEventId || !task.externalEventId) continue;
    const matches = await prisma.calendarEvent.findMany({ where: { userId, externalId: task.externalEventId }, take: 2 });
    if (matches.length === 1 && matches[0].connectionId === connection.id) tasks.set(matches[0].id, task);
  }
  const writes: Array<(tx: Prisma.TransactionClient) => Promise<unknown>> = [];
  let created = 0;
  let updated = 0;
  let deleted = 0;
  const retire = (row: CalendarEvent) => {
    if (row.deletedAt) return;
    const task = tasks.get(row.id);
    writes.push(async (tx) => {
      const result = await tx.calendarEvent.updateMany({
        where: { id: row.id, userId, updatedAt: row.updatedAt },
        data: { deletedAt: lastSyncedAt },
      });
      if (!result.count) throw new Error('CALENDAR_SYNC_STALE');
      if (task) await reconcileTask(tx, task, null);
    });
    deleted++;
  };
  // Delta pages can mention the same id multiple times. Apply only its final state.
  const incoming = new Map(result.events.map((event) => [event.externalId!, event]));
  for (const [externalId, event] of incoming) {
    const syncKey = connection.id + ':' + externalId;
    const existing = byKey.get(syncKey);
    const original = pushed.get(externalId);
    if (original && existing) retire(existing);
    const row = original ?? existing;
    if (removed.has(syncKey)) continue;
    if (event.deleted) {
      if (row) retire(row);
      continue;
    }
    const fields = {
      title: event.title,
      notes: event.notes ?? '',
      startAt: event.startAt,
      endAt: event.endAt,
      allDay: event.allDay ?? false,
      location: event.location ?? '',
    };
    if (!row) {
      writes.push((tx) =>
        tx.calendarEvent.create({
          data: {
            ...fields,
            userId,
            connectionId: connection.id,
            source: connection.provider,
            externalId,
            syncKey,
            timeZone: 'UTC',
          },
        }),
      );
      created++;
      continue;
    }
    if (original && row.deletedAt) continue;
    const task = tasks.get(row.id);
    // A Microsoft preview can be truncated. Keep the full local notes when the prefix matches.
    if ((original || task) && connection.provider === 'microsoft' && row.notes.startsWith(fields.notes)) fields.notes = row.notes;
    writes.push(async (tx) => {
      const saved = await tx.calendarEvent.updateMany({
        where: { id: row.id, userId, updatedAt: row.updatedAt },
        data: { ...fields, deletedAt: null },
      });
      if (!saved.count) throw new Error('CALENDAR_SYNC_STALE');
      if (
        task &&
        (+row.startAt !== +event.startAt ||
          +row.endAt !== +event.endAt ||
          row.title !== event.title ||
          row.notes !== fields.notes)
      ) {
        await reconcileTask(tx, task, fields);
      }
    });
    updated++;
  }
  if (fullSnapshot) {
    for (const row of [...previous, ...originals]) {
      const id = row.pushedExternalId ?? row.externalId;
      if (id && !incoming.has(id) && row.endAt > from && row.startAt < to) retire(row);
    }
  }
  // One transaction per batch keeps each well inside the transaction timeout however large the calendar.
  // Each batch first re-checks the claim under the connection's row lock, so once a newer sync claims
  // the connection this one stops writing.
  for (let i = 0; i < writes.length; i += SYNC_WRITE_BATCH) {
    const batch = writes.slice(i, i + SYNC_WRITE_BATCH);
    await prisma.$transaction(
      async (tx) => {
        const owned = await tx.calendarConnection.updateMany({
          where: { id: connection.id, userId, updatedAt: version },
          data: { updatedAt: version },
        });
        if (owned.count !== 1) throw new Error('CALENDAR_SYNC_STALE');
        for (const write of batch) await write(tx);
      },
      { timeout: SYNC_TRANSACTION_TIMEOUT_MS },
    );
  }
  const saved = await prisma.calendarConnection.updateMany({
    where: { id: connection.id, userId, updatedAt: version },
    data: {
      lastSyncedAt,
      status: 'connected',
      syncToken: result.syncToken,
      updatedAt: new Date(Math.max(Date.now(), +version + 1)),
    },
  });
  if (saved.count !== 1) throw new Error('CALENDAR_SYNC_STALE');
  return { created, updated, deleted, lastSyncedAt };
}

async function writableConnection(userId: string) {
  const prefs = await prisma.userPreference.findUnique({ where: { userId } });
  return prefs?.defaultCalendarId
    ? prisma.calendarConnection.findFirst({
        where: { id: prefs.defaultCalendarId, userId, writeEnabled: true, status: 'connected' },
      })
    : prisma.calendarConnection.findFirst({ where: { userId, writeEnabled: true, status: 'connected' } });
}

export async function pushTaskToExternal(userId: string, taskId: string) {
  const initial = await prisma.task.findFirst({ where: { id: taskId, userId } });
  if (!initial) return null;
  // No export to remove before first sync or after a successful deletion.
  if ((initial.deletedAt || initial.status === 'CANCELLED') && !initial.externalEventId) return null;
  return withCalendarWrite('task:' + taskId, async () => {
    const current = await prisma.task.findFirst({ where: { id: taskId, userId } });
    if (!current) return null;
    if (
      !initial.externalEventId &&
      current.externalEventId &&
      !current.deletedAt &&
      current.status !== 'CANCELLED' &&
      initial.title === current.title &&
      initial.notes === current.notes &&
      initial.durationMin === current.durationMin &&
      initial.startAt?.getTime() === current.startAt?.getTime()
    )
      return { externalId: current.externalEventId };
    return writeTask(userId, current);
  });
}

async function writeTask(userId: string, task: Task) {
  const deleting = task.deletedAt || task.status === 'CANCELLED';
  if (deleting && !task.externalEventId) return null;
  const matches = task.externalEventId
    ? await prisma.calendarEvent.findMany({
        where: { userId, externalId: task.externalEventId, ...(task.calendarEventId ? { id: task.calendarEventId } : {}) },
        include: { connection: true },
      })
    : [];
  if (task.externalEventId && (matches.length !== 1 || !matches[0].connection || matches[0].connection.userId !== userId))
    throw new Error('CALENDAR_LINK_UNRESOLVED');
  const connection = task.externalEventId ? matches[0].connection : await writableConnection(userId);
  if (!connection) return null;
  if (!connection.writeEnabled || connection.status !== 'connected') throw new Error('CALENDAR_WRITE_DISABLED');
  const provider = await calendarProviderFor(connection);
  if (deleting && task.externalEventId) {
    try {
      await provider.remove(task.externalEventId);
    } catch (error) {
      if (!gone(error)) throw error;
    }
    await prisma.$transaction(async (tx) => {
      await tx.calendarEvent.updateMany({
        where: { userId, id: matches[0].id },
        data: { deletedAt: new Date(), removedSyncKey: matches[0].syncKey },
      });
      await tx.task.update({ where: { id: task.id }, data: { externalEventId: null, calendarEventId: null } });
    });
    return { deleted: true };
  }
  const startAt = task.startAt;
  if (!startAt) return null;
  const endAt = new Date(startAt.getTime() + (task.durationMin || 30) * 60000);
  const written = await provider.upsert({
    title: task.title,
    startAt,
    endAt,
    notes: task.notes,
    creationKey: creationKey(connection.id, 'task:' + task.id),
    externalId: task.externalEventId ?? undefined,
  });
  await prisma.$transaction(async (tx) => {
    const mirror = await tx.calendarEvent.upsert({
      where: { syncKey: `${connection.id}:${written.externalId}` },
      create: {
        userId,
        connectionId: connection.id,
        source: connection.provider,
        externalId: written.externalId,
        syncKey: `${connection.id}:${written.externalId}`,
        title: task.title,
        startAt,
        endAt,
        notes: task.notes,
        timeZone: task.timeZone,
      },
      update: { title: task.title, startAt, endAt, notes: task.notes, deletedAt: null },
    });
    await tx.task.update({ where: { id: task.id }, data: { externalEventId: written.externalId, calendarEventId: mirror.id } });
  });
  return written;
}

// A daily repeat can hold a year of occurrences: bound the parallel writes and the time spent,
// and stop after the first failure so an unavailable provider does not hold the request open.
const EVENT_PUSH_CONCURRENCY = 5;
const EVENT_PUSH_BUDGET_MS = 40_000;
const gone = (error: unknown) => [404, 410].includes(Number((error as { status?: number }).status));

/**
 * Writes Nexdo-created events (source 'harbor') to the user's writable calendar, the one tasks use.
 * Each local event is one occurrence, so a repeating series is written as separate provider events.
 * A deleted event is removed from the calendar it was written to. Never throws: a provider failure
 * is logged and reported in the result, and the local events are left as saved.
 */
export async function pushEventToExternal(
  userId: string,
  eventIds: string | string[],
  options: { skipPushed?: boolean } = {},
): Promise<CalendarPushResult> {
  const ids = Array.isArray(eventIds) ? eventIds : [eventIds];
  let events;
  let fallback: CalendarConnection | null = null;
  try {
    events = await prisma.calendarEvent.findMany({
      where: { userId, id: { in: ids }, source: 'harbor', connectionId: null },
      include: { pushedConnection: true },
      orderBy: { startAt: 'asc' },
    });
    if (events.some((event) => !event.pushedConnection && !event.deletedAt)) fallback = await writableConnection(userId);
  } catch (error) {
    log('error', 'calendar.event_push_failed', { stage: 'load', message: error instanceof Error ? error.message : 'unknown' });
    return { status: 'failed', total: ids.length, succeeded: 0 };
  }
  const groups = new Map<string, { connection: CalendarConnection; events: typeof events }>();
  let succeeded = 0;
  let removed = 0;
  let failed = 0;
  let attempted = 0;
  for (const event of events) {
    // An id from a since-disconnected calendar (pushedConnectionId set null) is not reused elsewhere.
    const connection = event.pushedConnection ?? (event.deletedAt ? null : fallback);
    if (!connection) continue;
    attempted += 1;
    if (options.skipPushed && event.pushedConnection && event.pushedExternalId && !event.deletedAt) {
      succeeded += 1;
      continue;
    }
    const group = groups.get(connection.id) ?? { connection, events: [] };
    group.events.push(event);
    groups.set(connection.id, group);
  }
  const deadline = Date.now() + EVENT_PUSH_BUDGET_MS;
  let calendarName = fallback?.calendarName;
  for (const { connection, events: batch } of groups.values()) {
    calendarName ??= connection.calendarName;
    let provider;
    try {
      if (!connection.writeEnabled || connection.status !== 'connected') throw new Error('CALENDAR_WRITE_DISABLED');
      provider = await calendarProviderFor(connection);
    } catch (error) {
      log('warn', 'calendar.event_push_failed', {
        stage: 'connect',
        provider: connection.provider,
        message: error instanceof Error ? error.message : 'unknown',
      });
      failed += batch.length;
      continue;
    }
    let stopped = false;
    const queue = [...batch];
    const worker = async () => {
      for (let event = queue.shift(); event; event = queue.shift()) {
        if (stopped || Date.now() > deadline) {
          failed += 1;
          continue;
        }
        const eventId = event.id;
        try {
          const didRemove = await withCalendarWrite('event:' + eventId, async () => {
            const current = await prisma.calendarEvent.findFirstOrThrow({
              where: { userId, id: eventId, source: 'harbor', connectionId: null },
            });
            if (current.pushedConnectionId && current.pushedConnectionId !== connection.id)
              throw new Error('CALENDAR_CONNECTION_CHANGED');
            const externalId = current.pushedConnectionId ? (current.pushedExternalId ?? undefined) : undefined;
            if (current.deletedAt) {
              if (externalId) {
                try {
                  await provider.remove(externalId);
                } catch (error) {
                  if (!gone(error)) throw error;
                }
                await prisma.calendarEvent.updateMany({
                  where: { id: current.id, userId },
                  data: { pushedConnectionId: null, pushedExternalId: null, removedSyncKey: connection.id + ':' + externalId },
                });
              }
              return true;
            }
            if (externalId && (options.skipPushed || !event?.pushedExternalId)) return false;
            const write = {
              title: current.title,
              notes: current.notes,
              location: current.location,
              startAt: current.startAt,
              endAt: current.endAt,
            };
            // Never turn a failed PATCH into a POST. A missing remote event needs reconciliation.
            const written = await provider.upsert({
              ...write,
              externalId,
              creationKey: creationKey(connection.id, 'event:' + eventId),
            });
            await prisma.calendarEvent.updateMany({
              where: { id: current.id, userId },
              data: { pushedConnectionId: connection.id, pushedExternalId: written.externalId },
            });
            return false;
          });
          if (didRemove) removed++;
          succeeded += 1;
        } catch (error) {
          stopped = true;
          failed += 1;
          log('warn', 'calendar.event_push_failed', {
            stage: event.deletedAt ? 'remove' : 'upsert',
            provider: connection.provider,
            status: (error as { status?: number }).status,
            message: error instanceof Error ? error.message : 'unknown',
          });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(EVENT_PUSH_CONCURRENCY, batch.length) }, worker));
  }
  const status =
    attempted === 0
      ? 'not_connected'
      : failed === 0
        ? removed > 0 && removed === succeeded
          ? 'removed'
          : 'pushed'
        : succeeded === 0
          ? 'failed'
          : 'partial';
  return { status, total: attempted, succeeded, ...(calendarName ? { calendarName } : {}) };
}
