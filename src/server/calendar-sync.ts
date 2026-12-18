import { prisma } from './db';
import { calendarProviderFor, isCalendarAuthFailure, isCalendarListAuthFailure } from '@/providers/calendar';
import { createKey, reconcileTasks, withCalendarLease } from './calendar-links';
import type { CalendarEvent, CalendarConnection, Prisma } from '@/generated/prisma';
import type { CalendarPushResult } from '@/lib/calendar-push';
import { log } from '@/lib/logger';

// Calendar rows are written this many at a time, each batch in its own short transaction.
export const SYNC_WRITE_BATCH = 100;
// Headroom for a slow database; a batch normally takes well under a second.
const SYNC_TRANSACTION_TIMEOUT_MS = 30_000;

export async function syncConnection(userId: string, connectionId: string) {
  const connection = await prisma.calendarConnection.findFirst({ where: { id: connectionId, userId } });
  if (!connection) throw new Error('NOT_FOUND');
  let provider;
  try { provider = await calendarProviderFor(connection); }
  catch (error) {
    // A revoked or missing grant needs reconnecting, so the app shows "Needs reconnecting". Transient
    // failures (network, timeout, 5xx, rate limit) leave the status alone and are retried next sync.
    if (isCalendarAuthFailure(error)) await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'error' } });
    throw error;
  }
  // Obtaining the adapter can refresh credentials and advance updatedAt.
  const syncVersion = await prisma.calendarConnection.findUniqueOrThrow({ where: { id: connection.id } });
  const from = new Date(Date.now() - 30 * 86400000);
  const to = new Date(Date.now() + 365 * 86400000);
  const listStarted = new Date();
  let result;
  let fullSnapshot = !syncVersion.syncToken;
  // Only a lost sign-in or a missing calendar (404: deleted or unshared) marks the connection for
  // reconnecting; anything else (network, timeout, 5xx, 429, a rate-limit 403) leaves status and
  // lastSyncedAt as they were and is retried on the next sync.
  const failed = async (error: unknown) => {
    if (isCalendarListAuthFailure(error)) await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'error' } });
    return error;
  };
  try {
    result = await provider.list(from, to, syncVersion.syncToken);
  } catch (error) {
    if ((error as { status?: number }).status !== 410) throw await failed(error);
    fullSnapshot = true;
    try { result = await provider.list(from, to, null); }
    catch (retryError) { throw await failed(retryError); }
  }
  if (result.events.some((event) => !event.externalId || (!event.deleted && (!Number.isFinite(+event.startAt) || !Number.isFinite(+event.endAt) || event.endAt <= event.startAt)))) {
    await prisma.calendarConnection.update({ where: { id: connection.id }, data: { status: 'error' } });
    throw new Error('INVALID_CALENDAR_DATA');
  }
  const lastSyncedAt = new Date();
  // Claim this snapshot before changing rows. A slower request cannot overwrite a newer sync. The claim
  // moves only updatedAt: the sync token and lastSyncedAt are saved after every row is written, so a
  // sync that fails part way is listed again from the same token next time.
  const version = new Date(Math.max(+lastSyncedAt, +syncVersion.updatedAt + 1));
  const claimed = await prisma.calendarConnection.updateMany({ where: { id: connection.id, userId, updatedAt: syncVersion.updatedAt }, data: { updatedAt: version } });
  if (claimed.count !== 1) throw new Error('CALENDAR_SYNC_STALE');
  const previous = await prisma.calendarEvent.findMany({ where: { userId, connectionId } });
  const byKey = new Map(previous.map(row => [row.syncKey, row]));
  // Retain provider identities on deleted originals so stale pages cannot import copies.
  const originals = await prisma.calendarEvent.findMany({ where: { userId, pushedConnectionId: connectionId } });
  const pushed = new Map(originals.map(row => [row.pushedExternalId ?? row.externalId, row]));
  const writes: Array<(tx: Prisma.TransactionClient) => Promise<unknown>> = [];
  let created = 0; let updated = 0; let deleted = 0;
  const seen = new Set<string>();
  function retire(row: CalendarEvent) {
    if (row.deletedAt) return;
    writes.push(async tx => {
      const changed = await tx.calendarEvent.updateMany({ where: { userId, id: row.id, updatedAt: row.updatedAt, deletedAt: null }, data: { deletedAt: lastSyncedAt } });
      if (changed.count) { deleted++; await reconcileTasks(tx, row, null); }
    });
  }
  // Delta pages can repeat an id. Only apply its final state.
  for (const event of new Map(result.events.map(item => [item.externalId!, item])).values()) {
    const syncKey = connectionId + ':' + event.externalId;
    const mirror = byKey.get(syncKey);
    const original = pushed.get(event.externalId!);
    if (original && mirror) { retire(mirror); seen.add(mirror.id); }
    const existing = original ?? mirror;
    if (existing) seen.add(existing.id);
    if (existing?.deletedAt || (existing && existing.updatedAt > listStarted)) continue;
    if (event.deleted) { if (existing) retire(existing); continue; }
    const data = { title: event.title, notes: event.notes ?? '', startAt: event.startAt, endAt: event.endAt, allDay: event.allDay ?? false, location: event.location ?? '' };
    if (!existing) {
      writes.push(tx => tx.calendarEvent.upsert({ where: { syncKey }, update: {},
        create: { ...data, userId, connectionId, source: connection.provider, externalId: event.externalId, syncKey, timeZone: 'UTC' },
      }));
      created++;
    } else {
      updated++;
      writes.push(async tx => {
        const changed = await tx.calendarEvent.updateMany({ where: { userId, id: existing.id, updatedAt: existing.updatedAt, deletedAt: null }, data });
        if (changed.count && (existing.title !== data.title || existing.notes !== data.notes || +existing.startAt !== +data.startAt || +existing.endAt !== +data.endAt)) {
          await reconcileTasks(tx, existing, data);
        }
      });
    }
  }
  if (fullSnapshot) {
    for (const row of [...previous, ...originals]) {
      if (!seen.has(row.id) && row.endAt > from && row.startAt < to && row.updatedAt <= listStarted) retire(row);
    }
  }
  // One transaction per batch keeps each well inside the transaction timeout however large the calendar.
  // Each batch first re-checks the claim under the connection's row lock, so once a newer sync claims
  // the connection this one stops writing.
  for (let i = 0; i < writes.length; i += SYNC_WRITE_BATCH) {
    const batch = writes.slice(i, i + SYNC_WRITE_BATCH);
    await prisma.$transaction(async (tx) => {
      const owned = await tx.calendarConnection.updateMany({ where: { id: connection.id, userId, updatedAt: version }, data: { updatedAt: version } });
      if (owned.count !== 1) throw new Error('CALENDAR_SYNC_STALE');
      for (const write of batch) await write(tx);
    }, { timeout: SYNC_TRANSACTION_TIMEOUT_MS });
  }
  const saved = await prisma.calendarConnection.updateMany({ where: { id: connection.id, userId, updatedAt: version }, data: {
    lastSyncedAt, status: 'connected', syncToken: result.syncToken,
    updatedAt: new Date(Math.max(Date.now(), +version + 1)),
  } });
  if (saved.count !== 1) throw new Error('CALENDAR_SYNC_STALE');
  return { created, updated, deleted, lastSyncedAt };
}

async function writableConnection(userId: string) {
  const prefs = await prisma.userPreference.findUnique({ where: { userId } });
  return prefs?.defaultCalendarId
    ? prisma.calendarConnection.findFirst({ where: { id: prefs.defaultCalendarId, userId, writeEnabled: true, status: 'connected' } })
    : prisma.calendarConnection.findFirst({ where: { userId, writeEnabled: true, status: 'connected' } });
}

export async function pushTaskToExternal(userId: string, taskId: string) {
  const key = 'task:' + taskId;
  return withCalendarLease(key, async () => {
    const task = await prisma.task.findFirst({ where: { id: taskId, userId } });
    if (!task) return null;
    const deleting = Boolean(task.deletedAt || task.status === 'CANCELLED');
    if (!task.externalEventId && (deleting || !task.startAt || task.calendarEventId)) return null;
    const matches = task.externalEventId ? await prisma.calendarEvent.findMany({ where: { userId, externalId: task.externalEventId, ...(task.calendarEventId ? { id: task.calendarEventId } : {}) }, include: { connection: true } }) : [];
    const linked = matches[0];
    if (task.externalEventId && (matches.length !== 1 || linked.connection?.userId !== userId)) throw new Error('CALENDAR_LINK_UNRESOLVED');
    const connection = linked ? linked.connection : await writableConnection(userId);
    if (!connection) return null;
    if (!connection.writeEnabled || connection.status !== 'connected') throw new Error('CALENDAR_WRITE_DISABLED');
    if (linked?.deletedAt && !deleting) return null;
    const provider = await calendarProviderFor(connection);
    if (deleting && task.externalEventId) {
      await prisma.calendarEvent.updateMany({ where: { id: linked.id, userId }, data: { deletedAt: new Date() } });
      try { await provider.remove(task.externalEventId); } catch (error) { if (!gone(error)) throw error; }
      await prisma.task.updateMany({ where: { id: taskId, userId, externalEventId: task.externalEventId }, data: { externalEventId: null, calendarEventId: null } });
      return { deleted: true };
    }
    if (!task.startAt || deleting) return null;
    const startAt = task.startAt;
    const endAt = new Date(+startAt + (task.durationMin || 30) * 60000);
    const active = { id: taskId, userId, deletedAt: null, status: { not: 'CANCELLED' }, updatedAt: task.updatedAt };
    if (!await prisma.task.findFirst({ where: active })) return null;
    const data = { title: task.title, startAt, endAt, notes: task.notes };
    let written;
    try {
      written = await provider.upsert({ ...data, externalId: task.externalEventId ?? undefined,
        createKey: createKey(connection.id, key + ':' + startAt.toISOString()) });
    } catch (error) {
      if (!linked || !gone(error)) throw error;
      await prisma.$transaction(async tx => {
        await tx.calendarEvent.update({ where: { id: linked.id }, data: { deletedAt: new Date() } });
        await reconcileTasks(tx, linked, null);
      });
      return { deleted: true };
    }
    const syncKey = connection.id + ':' + written.externalId;
    const keep = await prisma.$transaction(async tx => {
      const mirror = await tx.calendarEvent.upsert({ where: { syncKey },
        create: { ...data, userId, connectionId: connection.id, source: connection.provider, externalId: written.externalId, syncKey, timeZone: task.timeZone },
        update: data,
      });
      if (mirror.deletedAt) return false;
      const attached = await tx.task.updateMany({ where: { id: taskId, userId, deletedAt: null, status: { not: 'CANCELLED' }, externalEventId: task.externalEventId, startAt: { not: null } },
        data: { externalEventId: written.externalId, calendarEventId: mirror.id } });
      if (!attached.count) await tx.calendarEvent.update({ where: { id: mirror.id }, data: { deletedAt: new Date() } });
      return attached.count === 1;
    });
    if (!keep) {
      try { await provider.remove(written.externalId); } catch (error) { if (!gone(error)) throw error; }
      return { deleted: true };
    }
    return written;
  });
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
export async function pushEventToExternal(userId: string, eventIds: string | string[], options: { skipPushed?: boolean } = {}): Promise<CalendarPushResult> {
  const ids = Array.isArray(eventIds) ? eventIds : [eventIds];
  let events;
  let fallback: CalendarConnection | null = null;
  try {
    events = await prisma.calendarEvent.findMany({ where: { userId, id: { in: ids }, source: 'harbor', connectionId: null }, include: { pushedConnection: true }, orderBy: { startAt: 'asc' } });
    if (events.some((event) => !event.pushedConnection && !event.deletedAt)) fallback = await writableConnection(userId);
  } catch (error) {
    log('error', 'calendar.event_push_failed', { stage: 'load', message: error instanceof Error ? error.message : 'unknown' });
    return { status: 'failed', total: ids.length, succeeded: 0 };
  }
  const groups = new Map<string, { connection: CalendarConnection; events: typeof events }>();
  let succeeded = 0; let removed = 0; let failed = 0; let attempted = 0;
  for (const event of events) {
    // An id from a since-disconnected calendar (pushedConnectionId set null) is not reused elsewhere.
    const connection = event.pushedConnection ?? (event.deletedAt ? null : fallback);
    if (!connection) continue;
    attempted += 1;
    if (options.skipPushed && event.pushedConnection && event.pushedExternalId && !event.deletedAt) { succeeded += 1; continue; }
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
      log('warn', 'calendar.event_push_failed', { stage: 'connect', provider: connection.provider, message: error instanceof Error ? error.message : 'unknown' });
      failed += batch.length;
      continue;
    }
    let stopped = false;
    const queue = [...batch];
    const worker = async () => {
      for (let event = queue.shift(); event; event = queue.shift()) {
        if (stopped || Date.now() > deadline) { failed += 1; continue; }
        const id = event.id;
        try {
          const result = await withCalendarLease('event:' + id, async () => {
            const current = await prisma.calendarEvent.findFirstOrThrow({ where: { id, userId, source: 'harbor', connectionId: null } });
            if (current.pushedConnectionId && current.pushedConnectionId !== connection.id) throw new Error('CALENDAR_LINK_CHANGED');
            const externalId = current.pushedConnectionId === connection.id ? current.pushedExternalId ?? undefined : undefined;
            const remove = async (remoteId: string) => {
              try { await provider.remove(remoteId); } catch (error) { if (!gone(error)) throw error; }
              // Keep a scoped tombstone even after the active write-back link is cleared.
              await prisma.calendarEvent.updateMany({ where: { id, userId, deletedAt: { not: null } },
                data: { pushedConnectionId: connection.id, externalId: remoteId, pushedExternalId: null } });
            };
            if (current.deletedAt) {
              if (externalId) await remove(externalId);
              return 'removed';
            }
            if (externalId && (options.skipPushed || !event?.pushedExternalId)) return 'pushed';
            const { title, notes, location, startAt, endAt } = current;
            let written;
            try {
              written = await provider.upsert({ title, notes, location, startAt, endAt, externalId, createKey: createKey(connection.id, 'event:' + id) });
            } catch (error) {
              if (!externalId || !gone(error)) throw error;
              await prisma.$transaction(async tx => {
                await tx.calendarEvent.update({ where: { id }, data: { deletedAt: new Date() } });
                await reconcileTasks(tx, current, null);
              });
              return 'removed';
            }
            const saved = await prisma.calendarEvent.updateMany({ where: { id, userId },
              data: { pushedConnectionId: connection.id, pushedExternalId: written.externalId } });
            if (!saved.count || !await prisma.calendarEvent.findFirst({ where: { id, userId, deletedAt: null } })) {
              await remove(written.externalId);
              return 'removed';
            }
            return 'pushed';
          });
          if (result === 'removed') removed++;
          succeeded += 1;
        } catch (error) {
          stopped = true;
          failed += 1;
          log('warn', 'calendar.event_push_failed', { stage: event.deletedAt ? 'remove' : 'upsert', provider: connection.provider, status: (error as { status?: number }).status, message: error instanceof Error ? error.message : 'unknown' });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(EVENT_PUSH_CONCURRENCY, batch.length) }, worker));
  }
  const status = attempted === 0 ? 'not_connected'
    : failed === 0 ? (removed > 0 && removed === succeeded ? 'removed' : 'pushed')
    : succeeded === 0 ? 'failed' : 'partial';
  return { status, total: attempted, succeeded, ...(calendarName ? { calendarName } : {}) };
}

// Imported events stay on their originating calendar. Never POST a replacement
// or send an Outlook body preview back as the full description.
export async function writeImportedEvent(row: CalendarEvent, changes: { title?: string; notes?: string; location?: string; startAt?: Date; endAt?: Date } | null) {
  const { userId, connectionId, externalId } = row;
  if (!connectionId || !externalId || row.allDay || row.deletedAt) throw new Error('NOT_FOUND');
  return withCalendarLease('event:' + row.id, async () => {
    const connection = await prisma.calendarConnection.findFirst({
      where: { id: connectionId, userId, provider: row.source, writeEnabled: true, status: 'connected' },
    });
    if (!connection) throw new Error('NOT_FOUND');
    const provider = await calendarProviderFor(connection);
    if (!await prisma.calendarEvent.findFirst({ where: { id: row.id, userId, updatedAt: row.updatedAt, deletedAt: null } })) throw new Error('NOT_FOUND');
    try {
      if (changes) await provider.upsert({ externalId, title: changes.title ?? row.title,
        notes: changes.notes, location: changes.location,
        startAt: changes.startAt ?? row.startAt, endAt: changes.endAt ?? row.endAt });
      else await provider.remove(externalId);
    } catch (error) {
      if (!gone(error)) throw error;
      return false;
    }
    return true;
  });
}
