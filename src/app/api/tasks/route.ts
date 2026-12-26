import { createHash } from 'node:crypto';
import { validateTaskDates } from '@/lib/task-input';
import { healthRoute } from '@/server/health/telemetry';
import { requireAvailableSchedule } from '@/server/availability';
import { parseProjectId } from '@/server/projects';
import { jsonError, withUser } from '@/lib/http';
import { NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { createTask } from '@/server/tasks';
import { scheduleDefaultReminders, scheduleRequestedReminder } from '@/server/reminders';
import { assertReminderCallsUsable } from '@/server/reminder-calls';
import { prisma } from '@/server/db';
import { zonedDateTime } from '@/lib/time';
import { pushTaskToExternal } from '@/server/calendar-sync';
import { generateReplanProposal } from '@/server/replanner';
import { taskTimelineCondition } from '@/lib/task-timeline';
import { parseLifeReminder } from '@/lib/life-reminders';
import { inc } from '@/lib/metrics';

async function healthHandlerGET(req: Request) {
  const user = await requireUser();
  const params = new URL(req.url).searchParams;
  const query = params.get('q')?.trim().slice(0, 100);
  const status = params.get('status');
  const priority = params.get('priority');
  const energy = params.get('energy');
  const due = params.get('due');
  const now = new Date();
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60_000);
  const tasks = await prisma.task.findMany({
    where: {
      userId: user.id, deletedAt: null,
      AND: [taskTimelineCondition(params.get('timeline'), user.timeZone, now), ...(due === 'OVERDUE' ? [{ status: { notIn: ['COMPLETED', 'CANCELLED'] } }] : [])],
      ...(query ? { OR: [{ title: { contains: query } }, { notes: { contains: query } }, { waitingOn: { contains: query } }, { project: { name: { contains: query } } }] } : {}),
      ...(status && status !== 'ALL' ? { status } : {}),
      ...(priority && priority !== 'ALL' ? { priority } : {}),
      ...(energy && energy !== 'ALL' ? { energyLevel: energy } : {}),
      ...(due === 'OVERDUE' ? { dueAt: { lt: now } } : due === 'NEXT_24_HOURS' ? { dueAt: { gte: now, lte: tomorrow } } : due === 'UNSCHEDULED' ? { startAt: null } : {}),
    },
    include: { subtasks: true, category: true, project: true, recurrence: true, tags: { include: { tag: true } } },
    orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
  });
  return NextResponse.json({ tasks, timeZone: user.timeZone });
}

async function healthHandlerPOST(req: Request) {
  try {
    const user = await requireUser();
    const expectedOwner = req.headers?.get('x-nexdo-owner');
    if (expectedOwner && expectedOwner !== user.id) return Response.json({ error: 'Account changed. Refresh and try again.' }, { status: 409 });
    const body = await req.json();
    validateTaskDates(body);
    if (body.idempotencyKey !== undefined && (typeof body.idempotencyKey !== 'string' || !body.idempotencyKey.trim() || body.idempotencyKey.length > 200)) throw new Error('INVALID_TASK');
    const idempotencyKey = body.idempotencyKey === undefined ? undefined : 'task-post:' + createHash('sha256').update(JSON.stringify([user.id, body.idempotencyKey])).digest('hex');
    const existing = idempotencyKey ? await prisma.task.findFirst({ where: { userId: user.id, idempotencyKey } }) : null;
    const originalTitle = String(body.title ?? '').trim();
    const intent = parseLifeReminder(originalTitle, user.timeZone);
    const suppliedStartAt = body.startAt
      ? new Date(body.startAt)
      : body.date
        ? zonedDateTime(body.date, body.time || '09:00', user.timeZone)
        : null;
    const startAt = intent.recognized && intent.reminderDate ? intent.reminderDate : suppliedStartAt;
    // A reminder added by hand (web Quick Add → Reminder): a five-minute item that notifies at its own time,
    // saved the same way the voice assistant saves a reminder.
    const manualReminder = body.reminder === true && !intent.recognized && startAt !== null;
    const dueAt = intent.recognized ? intent.dueDate ?? startAt : startAt;
    // Individual reminders use push or a call. Email preferences belong to the daily briefing.
    const delivery = manualReminder ? {
      notifyPush: body.notifyPush !== false,
      notifyEmail: false,
      notifyCall: body.notifyCall === true,
    } : {};
    if (manualReminder && !delivery.notifyPush && !delivery.notifyCall) throw new Error('REMINDER_NO_DELIVERY');
    if (!existing && delivery.notifyCall) await assertReminderCallsUsable(user.id);
    if (!existing && !intent.recognized && !manualReminder) await requireAvailableSchedule(user.id, startAt, body.durationMin ?? 30, body.allowScheduleConflict);
    const task = await createTask({
      userId: user.id,
      idempotencyKey,
      projectId: body.projectId === undefined ? undefined : parseProjectId(body.projectId),
      title: intent.recognized ? intent.title : originalTitle,
      notes: body.notes,
      priority: body.priority,
      status: body.status ?? 'PLANNED',
      startAt,
      dueAt,
      kind: manualReminder ? 'REMINDER' : undefined,
      reminderAt: intent.recognized ? intent.reminderDate : manualReminder ? startAt : null,
      lifeReminderType: intent.recognized ? intent.reminderType : manualReminder ? 'general' : null,
      lifeReminderConfidence: intent.recognized ? intent.confidence : manualReminder ? 1 : null,
      originalUserText: intent.recognized ? intent.originalUserText : manualReminder ? originalTitle : null,
      durationMin: intent.recognized || manualReminder ? 5 : body.durationMin,
      energyLevel: ['LOW', 'MEDIUM', 'HIGH'].includes(body.energyLevel) ? body.energyLevel : undefined,
      waitingOn: body.waitingOn,
      critical: Boolean(body.critical),
      ...delivery,
    });
    const recurrence = intent.recognized ? intent.recurrenceRule : body.recurrence;
    if (recurrence?.frequency && ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(String(recurrence.frequency).toUpperCase())) {
      await prisma.recurrenceRule.upsert({ where: { taskId: task.id }, update: {}, create: { taskId: task.id, frequency: String(recurrence.frequency).toUpperCase(), interval: Math.max(1, Number(recurrence.interval) || 1), byWeekday: Array.isArray(recurrence.byWeekday) ? recurrence.byWeekday.join(',') : null, until: recurrence.until ? new Date(recurrence.until) : null, count: recurrence.count ? Math.max(1, Number(recurrence.count)) : null } });
    }
    // A call-only reminder has nothing for the pop-up scheduler to send.
    if (task.reminderAt) { if (task.notifyPush || task.critical) await scheduleRequestedReminder(user.id, task.id, task.reminderAt, task.critical); }
    else if (task.startAt) await scheduleDefaultReminders(user.id, task.id, task.dueAt ?? task.startAt, task.critical);
    if (startAt && !intent.recognized) await pushTaskToExternal(user.id, task.id);
    if (intent.recognized) {
      inc('life_reminder_created');
      if (intent.recurrenceRule) inc('life_reminder_recurring_created');
    }
    await generateReplanProposal(user.id);
    return NextResponse.json({ task });
  } catch (error) { return jsonError(error); }
}

export const GET = healthRoute('GET /api/tasks', (req: Request) => withUser(() => healthHandlerGET(req)));

export const POST = healthRoute('POST /api/tasks', healthHandlerPOST);
