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
// A delta naming more events than this reads the whole calendar instead of looking each one up.
const SYNC_LOOKUP_LIMIT = 500;
// Headroom for a slow database; a batch normally takes well under a second.
const SYNC_TRANSACTION_TIMEOUT_MS = 30_000;

// The same transaction updates the calendar, task and reminder generations. An external
// deletion removes the time block, not the user's unfinished work or completion history.
async function reconcileTask(tx: Prisma.TransactionClient, task: Task, event: CalendarWrite | null, previous: CalendarEvent) {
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
  const dueOnly = !task.startAt && task.idempotencyKey === 'calendar-task:' + previous.id;
  const anchor = task.startAt ?? previous.startAt;
  const delta = event ? +event.startAt - +anchor : 0;
  const coupled = task.dueAt && +task.dueAt === +anchor;
  const move = (date: Date | null) => date && new Date(+date + delta);
  const changed = await tx.task.updateMany({
    where,
    data: event
      ? {
          title: event.title,
          notes: event.notes ?? task.notes,
          startAt: dueOnly ? null : event.startAt,
          durationMin: Math.max(1, Math.round((+event.endAt - +event.startAt) / 60000)),
          dueAt: coupled ? move(task.dueAt) : task.dueAt,
          reminderAt: move(task.reminderAt),
        }
      : {
          externalEventId: null,
          calendarEventId: null,
          ...(active ? { startAt: null, dueAt: coupled ? null : task.dueAt, reminderAt: null, status: 'INBOX' } : {}),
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
    if (task.dueAt && !coupled && reminder.idempotencyKey !== id + ':requested') continue;
    const fireAt = new Date(+reminder.fireAt + delta);
    await tx.reminder.updateMany({
      where: { id: reminder.id, generation: reminder.generation, status: { not: 'CANCELLED' } },
      data: { fireAt, generation: { increment: 1 }, status: +fireAt < Date.now() ? 'EXPIRED' : 'SCHEDULED' },
    });
  }
}

export async function reconcileTasks(tx: Prisma.TransactionClient, row: CalendarEvent, next: CalendarWrite | null) {
  const tasks = await tx.task.findMany({ where: { userId: row.userId, OR: [
    { calendarEventId: row.id },
    { idempotencyKey: 'calendar-task:' + row.id, calendarEventId: null, startAt: null },
  ] } });
  for (const task of tasks) await reconcileTask(tx, task, next, row);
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
  // Rows this calendar already has. `ids` limits them to the events a listing mentioned.
  const stored = async (ids?: string[]) => ({
    previous: await prisma.calendarEvent.findMany({
      where: { userId, connectionId: connection.id, ...(ids ? { syncKey: { in: ids.map((id) => `${connection.id}:${id}`) } } : {}) },
    }),
    originals: await prisma.calendarEvent.findMany({
      where: { userId, pushedConnectionId: connection.id, pushedExternalId: ids ? { in: ids } : { not: null } },
    }),
  });
  let result;
  let fullSnapshot = !syncVersion.syncToken;
  // Capture a full snapshot's baseline before fetching: a row pushed during the listing isn't missing from it.
  let baseline = fullSnapshot ? await stored() : null;
  // A delta reads its rows after the listing, so note the newest change made before it.
  const latest = fullSnapshot ? null : (await prisma.calendarEvent.aggregate({
    where: { userId, OR: [{ connectionId: connection.id }, { pushedConnectionId: connection.id }] }, _max: { updatedAt: true },
  }))._max.updatedAt;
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
    baseline = await stored();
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
  // Delta pages can mention the same id multiple times. Apply only its final state.
  const incoming = new Map(result.events.map((event) => [event.externalId!, event]));
  // Most scheduled syncs change nothing or a few events, so a delta reads only the rows it mentions.
  const ids = fullSnapshot || incoming.size > SYNC_LOOKUP_LIMIT ? undefined : [...incoming.keys()];
  const nothing = !fullSnapshot && !incoming.size;
  if (!baseline) {
    baseline = nothing ? { previous: [], originals: [] } : await stored(ids);
    // Changed here while the provider was being listed: the listing may predate it, so list again next time.
    if ([...baseline.previous, ...baseline.originals].some((row) => (!latest || row.updatedAt > latest) && incoming.has(row.pushedExternalId ?? row.externalId ?? '')))
      throw new Error('CALENDAR_SYNC_STALE');
  }
  const { previous, originals } = baseline;
  const byKey = new Map(previous.map((event) => [event.syncKey, event]));
  const pushed = new Map(originals.map((row) => [row.pushedExternalId, row]));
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
  const rowIds = [...previous, ...originals].map((row) => row.id);
  const removed = new Set(
    nothing ? [] : (
      await prisma.calendarEvent.findMany({
        where: { userId, removedSyncKey: ids ? { in: ids.map((id) => `${connection.id}:${id}`) } : { startsWith: connection.id + ':' } },
        select: { removedSyncKey: true },
      })
    ).map((row) => row.removedSyncKey),
  );
  const linked = nothing ? [] : await prisma.task.findMany({ where: {
    userId, externalEventId: { not: null },
    ...(ids ? { OR: [{ calendarEventId: { in: rowIds } }, { calendarEventId: null, externalEventId: { in: ids } }] } : {}),
  } });
  const tasks = new Map(linked.filter((t) => t.calendarEventId).map((t) => [t.calendarEventId, t]));
  // Older tasks only stored the provider id. Resolve it only if unique across this user's calendars.
  for (const task of linked) {
    if (task.calendarEventId || !task.externalEventId) continue;
    const matches = await prisma.calendarEvent.findMany({ where: { userId, externalId: task.externalEventId }, take: 2 });
    if (matches.length === 1 && matches[0].connectionId === connection.id) tasks.set(matches[0].id, task);
  }
  const fromEvents = new Map((nothing ? [] : await prisma.task.findMany({ where: {
    userId, calendarEventId: null, startAt: null,
    idempotencyKey: ids ? { in: rowIds.map((id) => 'calendar-task:' + id) } : { startsWith: 'calendar-task:' },
  } })).map(t => [t.idempotencyKey, t]));
  const writes: Array<(tx: Prisma.TransactionClient) => Promise<unknown>> = [];
  let created = 0;
  let updated = 0;
  let deleted = 0;
  const retire = (row: CalendarEvent) => {
    if (row.deletedAt) return;
    const task = tasks.get(row.id);
    const derived = fromEvents.get('calendar-task:' + row.id);
    writes.push(async (tx) => {
      const result = await tx.calendarEvent.updateMany({
        where: { id: row.id, userId, updatedAt: row.updatedAt },
        data: { deletedAt: lastSyncedAt },
      });
      if (!result.count) throw new Error('CALENDAR_SYNC_STALE');
      if (task) await reconcileTask(tx, task, null, row);
      if (derived) await reconcileTask(tx, derived, null, row);
    });
    deleted++;
  };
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
      notes: event.notes ?? row?.notes ?? '',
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
    if (row.deletedAt) continue;
    updated++;
    // A full snapshot lists every event again; one that matches what is stored needs no write.
    if (
      row.title === fields.title && row.notes === fields.notes && +row.startAt === +fields.startAt &&
      +row.endAt === +fields.endAt && row.allDay === fields.allDay && row.location === fields.location
    ) continue;
    const task = tasks.get(row.id);
    const derived = fromEvents.get('calendar-task:' + row.id);
    writes.push(async (tx) => {
      const saved = await tx.calendarEvent.updateMany({
        where: { id: row.id, userId, updatedAt: row.updatedAt },
        data: { ...fields, deletedAt: null },
      });
      if (!saved.count) throw new Error('CALENDAR_SYNC_STALE');
      if (
        (task || derived) &&
        (+row.startAt !== +event.startAt ||
          +row.endAt !== +event.endAt ||
          row.title !== event.title ||
          row.notes !== fields.notes)
      ) {
        if (task) await reconcileTask(tx, task, fields, row);
        if (derived) await reconcileTask(tx, derived, fields, row);
      }
    });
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
  // `changed` counts rows actually written; `updated` also counts events listed again unchanged.
  return { created, updated, deleted, lastSyncedAt, changed: writes.length };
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
  if (!startAt || matches[0]?.deletedAt) return null;
  if (!await prisma.task.findFirst({ where: { id: task.id, userId, updatedAt: task.updatedAt, deletedAt: null, status: { not: 'CANCELLED' } } })) return null;
  const endAt = new Date(startAt.getTime() + (task.durationMin || 30) * 60000);
  const written = await provider.upsert({
    title: task.title,
    startAt,
    endAt,
    notes: task.notes,
    ...(connection.provider === 'microsoft' && matches[0] ? { previousNotes: matches[0].notes } : {}),
    creationKey: creationKey(connection.id, 'task:' + task.id),
    externalId: task.externalEventId ?? undefined,
  });
  const attached = await prisma.$transaction(async (tx) => {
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
      update: { title: task.title, startAt, endAt, notes: task.notes },
    });
    if (mirror.deletedAt) return false;
    const saved = await tx.task.updateMany({
      where: { id: task.id, userId, deletedAt: null, status: { not: 'CANCELLED' }, startAt: { not: null }, externalEventId: task.externalEventId },
      data: { externalEventId: written.externalId, calendarEventId: mirror.id },
    });
    if (!saved.count) await tx.calendarEvent.update({ where: { id: mirror.id }, data: { deletedAt: new Date(), removedSyncKey: mirror.syncKey } });
    return saved.count === 1;
  });
  // The task may have been cancelled during the provider request.
  if (!attached) {
    try { await provider.remove(written.externalId); } catch (error) { if (!gone(error)) throw error; }
    return { deleted: true };
  }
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
  options: { skipPushed?: boolean; previousNotes?: string } = {},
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
              notes: connection.provider === 'microsoft' && externalId && options.previousNotes === undefined ? undefined : current.notes,
              ...(connection.provider === 'microsoft' ? { previousNotes: options.previousNotes } : {}),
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
            const saved = await prisma.calendarEvent.update({
              where: { id: current.id, userId },
              data: { pushedConnectionId: connection.id, pushedExternalId: written.externalId },
            });
            if (!saved.deletedAt) return false;
            // DELETE can win while the first POST is in flight, before it has a link to remove.
            try { await provider.remove(written.externalId); } catch (error) { if (!gone(error)) throw error; }
            await prisma.calendarEvent.updateMany({
              where: { id: current.id, userId },
              data: { pushedConnectionId: null, pushedExternalId: null, removedSyncKey: connection.id + ':' + written.externalId },
            });
            return true;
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

// Imported events stay on their originating calendar. Never POST a replacement
// or send an Outlook body preview back as the full description.
export async function writeImportedEvent(row: CalendarEvent, changes: { title?: string; notes?: string; location?: string; startAt?: Date; endAt?: Date } | null) {
  const { userId, connectionId, externalId } = row;
  if (!connectionId || !externalId || row.allDay || row.deletedAt) throw new Error('NOT_FOUND');
  return withCalendarWrite('event:' + row.id, async () => {
    const connection = await prisma.calendarConnection.findFirst({
      where: { id: connectionId, userId, provider: row.source, writeEnabled: true, status: 'connected' },
    });
    if (!connection) throw new Error('NOT_FOUND');
    const provider = await calendarProviderFor(connection);
    if (!await prisma.calendarEvent.findFirst({ where: { id: row.id, userId, updatedAt: row.updatedAt, deletedAt: null } })) throw new Error('NOT_FOUND');
    try {
      if (changes) await provider.upsert({ externalId, title: changes.title ?? row.title,
        notes: changes.notes, location: changes.location,
        ...(connection.provider === 'microsoft' ? { previousNotes: row.notes } : {}),
        startAt: changes.startAt ?? row.startAt, endAt: changes.endAt ?? row.endAt });
      else await provider.remove(externalId);
    } catch (error) {
      if (!gone(error)) throw error;
      return false;
    }
    return true;
  });
}
