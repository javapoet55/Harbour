import { healthRoute } from '@/server/health/telemetry';
import { requireNonoverlappingBatch } from '@/lib/schedule-warning';
import { requireAvailableSchedule } from '@/server/availability';
import { NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { completeTasks, deleteTask } from '@/server/tasks';
import { followUpTaskChange } from '@/server/task-follow-ups';
import { jsonError } from '@/lib/http';

async function healthHandlerPATCH(req: Request) {
  try {
    const user = await requireUser();
    const body = await req.json();
    const ids: string[] = [...new Set<string>((Array.isArray(body.ids) ? body.ids : []).map((id: unknown) => String(id)))].slice(0, 100);
    if (!ids.length) return NextResponse.json({ error: 'Select at least one task.' }, { status: 400 });
    const owned = await prisma.task.count({ where: { userId: user.id, id: { in: ids }, deletedAt: null } });
    if (owned !== ids.length) return NextResponse.json({ error: 'One or more selected tasks are unavailable.' }, { status: 404 });

    if (['PLANNED', 'INBOX', 'IN_PROGRESS', 'WAITING'].includes(body.status)) {
      const tasks = await prisma.task.findMany({ where: { userId: user.id, id: { in: ids }, deletedAt: null } });
      requireNonoverlappingBatch(tasks.filter(task => task.status !== body.status).map(task => ({ start: task.startAt, durationMin: task.durationMin })), body.allowScheduleConflict);
      for (const task of tasks) if (task.status !== body.status) await requireAvailableSchedule(user.id, task.startAt, task.durationMin, body.allowScheduleConflict, task.id);
    }
    if (body.status === 'COMPLETED') await completeTasks(user.id, ids, body.allowScheduleConflict === true);
    else if (body.status === 'CANCELLED') await prisma.$transaction(async tx => {
      for (const id of ids) await deleteTask(user.id, id, tx);
    });
    else {
      const data: { status?: string; completedAt?: null; priority?: string; energyLevel?: string; projectId?: string | null } = {};
      if (['INBOX', 'PLANNED', 'IN_PROGRESS', 'WAITING'].includes(body.status)) { data.status = body.status; data.completedAt = null; }
      if (['LOW', 'NORMAL', 'HIGH', 'CRITICAL'].includes(body.priority)) data.priority = body.priority;
      if (['LOW', 'MEDIUM', 'HIGH'].includes(body.energyLevel)) data.energyLevel = body.energyLevel;
      if (typeof body.projectId === 'string' || body.projectId === null) data.projectId = body.projectId;
      if (!Object.keys(data).length) return NextResponse.json({ error: 'Choose a supported bulk change.' }, { status: 400 });
      if (data.projectId && !await prisma.project.count({ where: { id: data.projectId, userId: user.id, deletedAt: null } })) return NextResponse.json({ error: 'Project not found.' }, { status: 404 });
      await prisma.task.updateMany({ where: { userId: user.id, id: { in: ids }, deletedAt: null }, data });
    }
    await followUpTaskChange(user.id, {});
    return NextResponse.json({ updated: ids.length });
  } catch (error) {
    return jsonError(error);
  }
}

export const PATCH = healthRoute('PATCH /api/tasks/bulk', healthHandlerPATCH);
