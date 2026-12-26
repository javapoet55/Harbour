import { healthRoute } from '@/server/health/telemetry';
import { jsonError } from '@/lib/http';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { patchCalendarEvent, deleteCalendarEvent, editable, selection } from '@/server/calendar-changes';

const noStore = { 'Cache-Control': 'private, no-store' };

async function healthHandlerPATCH(req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    return patchCalendarEvent(user.id, (await ctx.params).id, await req.json().catch(() => null));
  } catch (error) { return jsonError(error); }
}

async function healthHandlerDELETE(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    return deleteCalendarEvent(user.id, (await ctx.params).id);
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
