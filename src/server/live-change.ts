import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { zonedDateTime } from '@/lib/time';
import { explicitTimeWarnings } from '@/lib/availability';
import { prisma } from './db';
import { loadScheduleContext } from './schedule-intelligence';
import { createTask, updateTask, scheduleTask, completeTask, deleteTask } from './tasks';
import { scheduleDefaultReminders } from './reminders';
import { followUpTaskChange } from './task-follow-ups';
import { editable, patchCalendarEvent, deleteCalendarEvent } from './calendar-changes';
import { executeVoiceTool } from './voice/tools';

const actions = ['create', 'edit', 'reschedule', 'delete', 'complete'] as const;
const kinds = ['task', 'appointment'] as const;
const priorities = ['LOW', 'NORMAL', 'HIGH', 'CRITICAL'] as const;
const title = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const local = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/);
export const change = z
  .object({
    kind: z.enum(kinds),
    action: z.enum(actions),
    title,
    existingStart: local.optional(),
    newTitle: title.optional(),
    start: local.optional(),
    due: local.optional(),
    durationMin: z.number().int().min(1).max(1440).optional(),
    priority: z.enum(priorities).optional(),
    location: title.optional(),
  })
  .strict();
type Change = z.infer<typeof change>;
const dateField = { type: 'string', description: 'Account local YYYY-MM-DDTHH:mm, 24 hour clock' };
export const changeTool = {
  type: 'function',
  name: 'propose_change',
  description:
    'Prepare ONE requested change for iPhone review. Never saves. Use exact current title, or desired title for create. Ask about missing or ambiguous details. Appointments need a start and duration on creation. Tasks can be unscheduled. Use existingStart to distinguish matches.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['kind', 'action', 'title'],
    properties: {
      kind: { type: 'string', enum: kinds },
      action: { type: 'string', enum: actions },
      title: { type: 'string' },
      newTitle: { type: 'string' },
      existingStart: dateField,
      start: dateField,
      due: dateField,
      durationMin: { type: 'integer', minimum: 1, maximum: 1440 },
      priority: { type: 'string', enum: priorities },
      location: { type: 'string' },
    },
  },
};

class Clarify extends Error {}
const changed = 'The review expired or the item changed. Ask for a new review.';
const intent = 'LIVE_CHANGE';
const cutoff = () => new Date(Date.now() - 5 * 60_000);

function instant(value: string, zone: string) {
  try {
    const date = zonedDateTime(value.slice(0, 10), value.slice(11), zone);
    const clock = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      dateStyle: 'short',
      timeStyle: 'short',
    });
    if ([-120, -60, -30, 30, 60, 120].some((m) => clock.format(+date + m * 60000) === clock.format(date)))
      throw Error();
    return date;
  } catch {
    throw new Clarify('Choose a valid, unambiguous local date and time.');
  }
}

function validate(c: Change) {
  const { action, kind, start, due, durationMin, priority, location, newTitle } = c;
  if ((kind === 'appointment' && (due || priority || action === 'complete')) || (kind === 'task' && location))
    throw new Clarify(
      'Only tasks have deadlines, priority and completion. Only appointments have locations.',
    );
  if (action === 'create' && kind === 'appointment' && (!start || !durationMin))
    throw new Clarify('Ask for the appointment start and duration.');
  if (
    (action === 'create' && (newTitle || c.existingStart)) ||
    (action === 'reschedule' && !start && !due) ||
    (action === 'edit' && !(newTitle || start || due || priority || durationMin || location)) ||
    (['complete', 'delete'].includes(action) &&
      (newTitle || start || due || durationMin || priority || location))
  )
    throw new Clarify('Ask for one specific change at a time.');
}

// Resolve twice. The same title must still identify the same version at approval.
async function prepare(userId: string, zone: string, c: Change) {
  validate(c);
  const isTask = c.kind === 'task';
  const creating = c.action === 'create';
  const startAt = c.start ? instant(c.start, zone) : undefined;
  const dueAt = c.due ? instant(c.due, zone) : undefined;
  if ((startAt && +startAt <= Date.now()) || (dueAt && +dueAt <= Date.now()))
    throw new Clarify('Choose a future date and time.');
  // Match case-insensitively while treating %, _ and other characters literally.
  const matches = creating
    ? []
    : isTask
      ? await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "Task" WHERE "userId" = ${userId}
        AND "deletedAt" IS NULL AND kind = 'TASK' AND status NOT IN ('COMPLETED', 'CANCELLED')
        AND LOWER(title) = LOWER(${c.title})`
      : await prisma.$queryRaw<{ id: string }[]>`SELECT id FROM "CalendarEvent" WHERE "userId" = ${userId}
        AND "deletedAt" IS NULL AND LOWER(title) = LOWER(${c.title})`;
  const where = {
    userId,
    deletedAt: null,
    id: { in: matches.map((m) => m.id) },
    ...(c.existingStart ? { startAt: instant(c.existingStart, zone) } : {}),
  };
  const tasks =
    !creating && isTask
      ? await prisma.task.findMany({
          where: { ...where, kind: 'TASK', status: { notIn: ['COMPLETED', 'CANCELLED'] } },
          include: { recurrence: true },
          take: 2,
        })
      : [];
  const events = !creating && !isTask ? await prisma.calendarEvent.findMany({ where, take: 2 }) : [];
  if (tasks.length + events.length > 1)
    throw new Clarify('Multiple matches. Ask for the original date and time.');
  const task = tasks[0],
    event = events[0];
  const target = task ?? event;
  if (!creating && (!target || target.title.toLowerCase() !== c.title.toLowerCase()))
    throw new Clarify('No exact match. Check the current title and original time.');
  if (event) {
    const allowed =
      !event.allDay &&
      (await prisma.calendarEvent.findFirst({
        where: { id: event.id, userId, ...editable(userId) },
        select: { id: true },
      }));
    if (!allowed) throw new Clarify('This appointment is read-only or all-day. Open Calendar to review it.');
    if (
      await prisma.task.findFirst({
        where: {
          userId,
          deletedAt: null,
          OR: [
            { calendarEventId: event.id },
            ...(event.externalId ? [{ externalEventId: event.externalId }] : []),
          ],
        },
      })
    )
      throw new Clarify('That appointment represents a task. Ask to change the task instead.');
  }
  const duration =
    c.durationMin ?? task?.durationMin ?? (event ? (+event.endAt - +event.startAt) / 60000 : 30);
  const start = startAt ?? target?.startAt;
  const end = start ? new Date(+start + duration * 60000) : undefined;
  const retimed = !!(startAt || c.durationMin);
  if (event && retimed && start && +start <= Date.now()) throw new Clarify('Choose a future start.');
  const coupled = task?.startAt && task.dueAt && +task.startAt === +task.dueAt;
  const due = dueAt ?? (creating || coupled ? start : task?.dueAt);
  const clock = new Intl.DateTimeFormat('en-US', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' });
  const when = (d?: Date | null) => (d ? clock.format(d) : 'Unscheduled');
  const lines = [zone, '', target?.title ?? c.title];
  if (target) {
    lines.push('Current time · ' + when(target.startAt) + (event ? ' – ' + when(event.endAt) : ''));
    if (task && c.priority) lines.push('Current priority · ' + task.priority);
    if (task?.dueAt) lines.push('Current deadline · ' + when(task.dueAt));
    if (event?.location) lines.push('Current location · ' + event.location);
  }
  if (c.newTitle) lines.push('New title · ' + c.newTitle);
  if (creating || retimed) {
    lines.push('Schedule · ' + when(start) + (end ? ' – ' + when(end) : ''), duration + ' minutes');
    if (task?.reminderAt && task.startAt && startAt)
      lines.push('Reminder · ' + when(new Date(+task.reminderAt + (+startAt - +task.startAt))));
  }
  if (isTask && due && (creating || dueAt || startAt)) lines.push('Deadline · ' + when(due));
  if (c.priority) lines.push('Priority · ' + c.priority);
  if (c.location) lines.push('Location · ' + c.location);
  if (isTask && start && (retimed || dueAt) && !task?.reminderAt)
    lines.push('Task alerts follow the scheduled deadline.');
  if (task?.recurrence && c.action === 'complete')
    lines.push('This repeating task may create its next occurrence.');
  if (isTask && start && due && +due < +start && (startAt || dueAt))
    lines.push('Warning · The deadline is before the scheduled start.');
  if (c.action === 'delete') lines.push('This removes the item from your schedule.');
  if (!isTask)
    lines.push(
      event?.connectionId
        ? 'Updates your connected ' + event.source + ' calendar.'
        : 'Syncs to enabled calendars. No invitations will be sent.',
    );
  if (start && end && retimed) {
    const context = await loadScheduleContext(
      userId,
      new Date(+start - 86400000),
      Math.ceil(duration / 1440) + 3,
      undefined,
      new Date(),
    );
    const warnings = explicitTimeWarnings(
      { ...context, events: context.events.filter((e) => e.id !== event?.id) },
      start,
      end,
      task?.id,
    );
    if (warnings.length) throw new Clarify('That time overlaps another item. Choose a different time.');
    lines.push(...context.contextWarnings);
  }
  const verb = {
    create: 'Create',
    edit: 'Edit',
    delete: 'Delete',
    reschedule: 'Reschedule',
    complete: 'Complete',
  }[c.action];
  const review = {
    title: verb + ' ' + c.kind + '?',
    summary: lines.join('\n'),
    label: 'Confirm ' + verb.toLowerCase(),
    destructive: c.action === 'delete',
  };
  return { review, target, startAt, dueAt, duration, end, retimed };
}

function snapshot(zone: string, c: Change, plan: Awaited<ReturnType<typeof prepare>>) {
  // Avoid retaining calendar details in the assistant history.
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify({
        zone,
        target: plan.target?.id,
        version: plan.target?.updatedAt,
        review: plan.review,
      }),
    )
    .digest('hex');
  return JSON.stringify({ c, fingerprint });
}

export async function propose(userId: string, zone: string, c: Change) {
  try {
    const plan = await prepare(userId, zone, c);
    await prisma.assistantAction.deleteMany({ where: { userId, intent, createdAt: { lt: cutoff() } } });
    const id = randomUUID();
    await prisma.assistantAction.create({
      data: { id, userId, intent, confirmation: 'REVIEW', payloadJson: snapshot(zone, c, plan) },
    });
    return {
      proposal: { id, ...plan.review },
      message: 'Pending. Ask the user to review and tap on iPhone. Nothing has been saved.',
    };
  } catch (e) {
    if (e instanceof Clarify) return { message: e.message };
    throw e;
  }
}

export async function decide(userId: string, zone: string, decision: { id: string; confirm: boolean }) {
  const where = {
    id: decision.id,
    userId,
    intent,
    confirmation: 'REVIEW',
    executed: false,
    createdAt: { gte: cutoff() },
  };
  const row = await prisma.assistantAction.findFirst({ where });
  // Consume before any external writes. A lost reply must never replay the mutation.
  if (!row || !(await prisma.assistantAction.deleteMany({ where })).count)
    return { saved: false, message: changed };
  if (!decision.confirm) return { saved: false, message: 'Cancelled. Nothing changed.' };
  const c = change.parse(JSON.parse(row.payloadJson).c);
  try {
    const plan = await prepare(userId, zone, c);
    if (snapshot(zone, c, plan) !== row.payloadJson) return { saved: false, message: changed };
    const { target, startAt, dueAt, duration, end, retimed } = plan;
    const id = target?.id,
      version = target?.updatedAt;
    if (c.kind === 'task') {
      const data = { title: c.newTitle, priority: c.priority, durationMin: c.durationMin };
      let saved;
      if (c.action === 'create')
        saved = await createTask({
          userId,
          title: c.title,
          priority: c.priority,
          startAt,
          dueAt,
          durationMin: duration,
          status: startAt ? 'PLANNED' : 'INBOX',
          idempotencyKey: 'voice:' + row.id,
        });
      else if (c.action === 'complete') saved = await completeTask(userId, id!, false, version);
      else if (c.action === 'delete') saved = await deleteTask(userId, id!, undefined, version);
      else if (startAt)
        saved = await scheduleTask(userId, id!, startAt, duration, { ...data, dueAt }, version);
      else saved = await updateTask(userId, id!, { ...data, dueAt }, version);
      if (c.action === 'create' && saved.startAt)
        await scheduleDefaultReminders(userId, saved.id, saved.dueAt ?? saved.startAt, saved.critical);
      await followUpTaskChange(userId, { push: [saved.id] });
    } else {
      let result;
      if (c.action === 'create') {
        result = await executeVoiceTool(userId, row.id, 'live', 'create_calendar_event', {
          title: c.title,
          location: c.location,
          startAt: startAt!.toISOString(),
          endAt: end!.toISOString(),
        });
      } else {
        const response =
          c.action === 'delete'
            ? await deleteCalendarEvent(userId, id!, version)
            : await patchCalendarEvent(
                userId,
                id!,
                {
                  title: c.newTitle,
                  location: c.location,
                  ...(retimed
                    ? { startAt: (startAt ?? target!.startAt!).toISOString(), endAt: end!.toISOString() }
                    : {}),
                },
                version,
              );
        result = await response.json();
      }
      if (!result.success)
        return { saved: false, message: 'Unable to verify this change. Check Calendar before trying again.' };
      if (result.warnings?.length)
        return { saved: true, message: 'Saved in NexDo. Check connected calendar sync.' };
    }
    return {
      saved: true,
      message:
        'Confirmed. The ' +
        c.kind +
        ' was ' +
        {
          create: 'created',
          edit: 'updated',
          reschedule: 'rescheduled',
          complete: 'completed',
          delete: 'deleted',
        }[c.action] +
        '.',
    };
  } catch (e) {
    if (e instanceof Clarify) return { saved: false, message: e.message };
    if (e instanceof Error && e.message === 'VOICE_DUPLICATE')
      return { saved: false, message: 'A matching task already exists.' };
    throw e;
  }
}
