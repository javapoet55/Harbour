import { healthRoute } from '@/server/health/telemetry';
import { jsonError } from '@/lib/http';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { reconcileTasks, pushEventToExternal, writeImportedEvent } from '@/server/calendar-sync';
import { calendarPushMessage, calendarPushWarning } from '@/lib/calendar-push';
import { z } from 'zod';

const timestamp = z.string().datetime({ offset: true });
const input = z.object({ completed: z.boolean().optional(), title: z.string().trim().min(1).max(200).optional(), notes: z.string().max(4000).optional(), location: z.string().max(200).optional(), startAt: timestamp.optional(), endAt: timestamp.optional() }).strict();
const selection = { id: true, title: true, notes: true, location: true, startAt: true, endAt: true, timeZone: true, allDay: true, source: true, connectionId: true, completedAt: true } as const;
const noStore = { 'Cache-Control': 'private, no-store' };

function editable(userId: string) {
  return { OR: [
    { source: 'harbor', connectionId: null },
    { source: { in: ['google', 'microsoft'] }, allDay: false, externalId: { not: null },
      connection: { userId, writeEnabled: true, status: 'connected' } },
  ] };
}

async function healthHandlerPATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const body = input.safeParse(await req.json().catch(() => null));
    if (!body.success || !Object.keys(body.data).length) return Response.json({ error: 'Invalid event details.' }, { status: 400 });
    const completionOnly = Object.keys(body.data).every(key => key === 'completed');
    const existing = completionOnly
      ? await prisma.calendarEvent.findFirst({ where: { id, userId: user.id, deletedAt: null } })
      : await prisma.calendarEvent.findFirst({ where: { id, userId: user.id, deletedAt: null, ...editable(user.id) } });
    if (!existing) throw new Error('NOT_FOUND');
    const startAt = body.data.startAt ? new Date(body.data.startAt) : existing.startAt;
    const endAt = body.data.endAt ? new Date(body.data.endAt) : existing.endAt;
    const retimed = body.data.startAt !== undefined || body.data.endAt !== undefined;
    if (retimed && (+startAt <= Date.now() || +endAt <= +startAt || +endAt - +startAt > 7 * 86400000)) return Response.json({ error: 'Choose a future start and an end within seven days.' }, { status: 400 });
    const { completed, ...details } = body.data;
    const changes = { title: details.title, notes: details.notes, location: details.location, ...(retimed ? { startAt, endAt } : {}) };
    const imported = !completionOnly && Boolean(existing.connectionId);
    const missing = imported && !await writeImportedEvent(existing, changes);
    await prisma.$transaction(async tx => {
      const changed = await tx.calendarEvent.updateMany({
        where: { id, userId: user.id, deletedAt: null, updatedAt: existing.updatedAt },
        data: missing ? { deletedAt: new Date() } : {
          ...changes,
          ...(completed === undefined ? {} : { completedAt: completed ? existing.completedAt ?? new Date() : null }),
        },
      });
      if (changed.count !== 1) throw new Error('NOT_FOUND');
      if (!completionOnly) await reconcileTasks(tx, existing, missing ? null : {
        title: details.title ?? existing.title, notes: details.notes ?? existing.notes, startAt, endAt,
      });
    });
    if (missing) throw new Error('NOT_FOUND');
    const event = await prisma.calendarEvent.findUniqueOrThrow({ where: { id }, select: selection });
    if (completionOnly) return Response.json({ success: true, event }, { headers: noStore });
    const calendarPush = imported ? { status: 'pushed' as const, total: 1, succeeded: 1 }
      : details.notes === undefined || details.notes === existing.notes
        ? await pushEventToExternal(user.id, id)
        : await pushEventToExternal(user.id, id, { previousNotes: existing.notes });
    const warning = calendarPushWarning(calendarPush, 'updated');
    return Response.json({ success: true, event, calendarPush, ...(warning ? { warnings: [warning] } : {}), message: calendarPushMessage(calendarPush, 'updated') }, { headers: noStore });
  } catch (error) {
    if (error instanceof Error && error.message === 'OUTLOOK_NOTES_CONFLICT')
      return Response.json({ error: 'Outlook notes may have changed or contain formatting. Edit the notes in Outlook and sync again.' }, { status: 409 });
    return jsonError(error);
  }
}

async function healthHandlerDELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    // Retain access to our own tombstone so a failed external removal can be retried.
    const existing = await prisma.calendarEvent.findFirst({ where: { id, userId: user.id, ...editable(user.id) } });
    if (!existing) throw new Error('NOT_FOUND');
    if (!existing.deletedAt) {
      if (existing.connectionId) await writeImportedEvent(existing, null);
      await prisma.$transaction(async tx => {
        const changed = await tx.calendarEvent.updateMany({ where: { id, userId: user.id, deletedAt: null }, data: { deletedAt: new Date(), removedSyncKey: existing.connectionId ? existing.syncKey : undefined } });
        if (changed.count !== 1) throw new Error('NOT_FOUND');
        await reconcileTasks(tx, existing, null);
      });
    }
    const calendarPush = existing.connectionId ? { status: 'removed' as const, total: 1, succeeded: 1 } : await pushEventToExternal(user.id, id);
    const warning = calendarPushWarning(calendarPush, 'deleted');
    return Response.json({ success: true, calendarPush, ...(warning ? { warnings: [warning] } : {}), message: calendarPushMessage(calendarPush, 'deleted') }, { headers: noStore });
  } catch (error) { return jsonError(error); }
}

export const PATCH = healthRoute('PATCH /api/calendar/events/[id]', healthHandlerPATCH);

export const DELETE = healthRoute('DELETE /api/calendar/events/[id]', healthHandlerDELETE);

async function healthHandlerGET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const event = await prisma.calendarEvent.findFirst({ where: { id, userId: user.id, deletedAt: null }, select: selection });
    if (!event) throw new Error('NOT_FOUND');
    const canWrite = Boolean(event.connectionId && await prisma.calendarEvent.findFirst({
      where: { id, userId: user.id, deletedAt: null, ...editable(user.id) }, select: { id: true },
    }));
    return Response.json({ event: { ...event, canWrite } }, { headers: noStore });
  } catch (error) { return jsonError(error); }
}
export const GET = healthRoute('GET /api/calendar/events/[id]', healthHandlerGET);
