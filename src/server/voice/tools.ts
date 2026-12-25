import { existingVoiceItem, lockVoiceWrites } from './duplicate';
import { moduleSchemas, isModuleTool, executeModuleTool } from '../assistant-modules';
import { voiceClock } from './time-context';
import { ScheduleWarning } from '@/lib/schedule-warning';
import { checkCreationAvailability } from '@/server/availability';
import { addDays, startOfLocalDay, tzToday, ymd } from '@/lib/time';
import { availability, explicitTimeWarnings } from '@/lib/availability';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { prisma } from '@/server/db';
import { createTask, updateTask, scheduleTask, completeTask, deleteTask } from '@/server/tasks';
import { scheduleDefaultReminders, scheduleRequestedReminder } from '@/server/reminders';
import { listEventsInRange } from '@/server/agenda';
import { pushEventToExternal, pushTaskToExternal } from '@/server/calendar-sync';
import { calendarPushMessage, calendarPushWarning } from '@/lib/calendar-push';
import { generateReplanProposal } from '@/server/replanner';
import { LIFE_REMINDER_TYPES, parseLifeReminder } from '@/lib/life-reminders';
import { inc } from '@/lib/metrics';

const timestamp = z.string().datetime({ offset: true });
const fields = { title: z.string().trim().min(1).max(200), notes: z.string().max(4000), scheduledAt: timestamp, durationMin: z.number().int().min(1).max(1440), categoryName: z.string().trim().min(1).max(80) };
const recurrence = z.object({ frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']), interval: z.number().int().min(1).max(120) }).strict();
const id = z.string().min(1).max(200);
const schemas = {
  ...moduleSchemas,
  get_current_time: z.object({}).strict(),
  get_recommendations: z.object({ minutes: z.number().int().min(1).max(480).optional() }).strict(),
  list_categories: z.object({}).strict(),
  create_calendar_event: z.object({ allowScheduleConflict: z.boolean().optional(), title: fields.title, notes: fields.notes.optional(), startAt: timestamp, endAt: timestamp, location: z.string().max(200).optional() }).strict(),
  create_reminder: z.object({ title: fields.title, notes: fields.notes.optional(), categoryName: fields.categoryName.optional(), scheduledAt: timestamp, dueAt: timestamp.optional(), originalUserText: z.string().max(500).optional(), lifeReminderType: z.enum(LIFE_REMINDER_TYPES).optional(), recurrence: recurrence.optional() }).strict(),
  create_task: z.object({ allowScheduleConflict: z.boolean().optional(), title: fields.title, notes: fields.notes.optional(), scheduledAt: timestamp, durationMin: fields.durationMin, categoryName: fields.categoryName.optional() }).strict(),
  update_task: z.object({ allowScheduleConflict: z.boolean().optional(), taskId: id, title: fields.title.optional(), notes: fields.notes.optional(), categoryName: fields.categoryName.optional(), scheduledAt: timestamp.optional(), durationMin: fields.durationMin.optional(), recurrence: z.null().optional() }).strict(),
  delete_task: z.object({ taskId: id }).strict(), complete_task: z.object({ allowScheduleConflict: z.boolean().optional(), taskId: id }).strict(),
  find_tasks: z.object({ query: z.string().trim().min(2).max(100) }).strict(),
  get_schedule: z.object({ from: timestamp, to: timestamp }).strict(),
  find_free_time: z.object({ from: timestamp, to: timestamp, durationMin: fields.durationMin }).strict(),
};
const selection = { id: true, title: true, status: true, priority: true, durationMin: true, startAt: true, dueAt: true } as const;
export function validateVoiceTool(name: string, args: unknown) {
  const schema = schemas[name as keyof typeof schemas];
  if (!schema) throw new Error('Unsupported tool');
  return schema.parse(args);
}
// Reconcile a lost reply without executing a tool, scheduling reminders or
// pushing to a connected calendar. A missing row is not proof of a failed write.
export async function verifyVoiceCreation(userId: string, sessionId: string, callId: string,
  name: string, input: unknown, projectId?: string) {
  const args = validateVoiceTool(name, input) as Record<string, unknown>;
  const key = createHash('sha256').update([userId, sessionId, callId].join(':')).digest('hex');
  const unknown = { success: false, uncertain: true, error: 'Save unverified. Check the original record before retrying.' };
  if (name === 'create_task') {
    const task = await prisma.task.findFirst({
      where: { userId, idempotencyKey: 'voice:' + key, deletedAt: null, projectId: projectId ?? null,
        title: String(args.title), startAt: new Date(String(args.scheduledAt)), durationMin: Number(args.durationMin),
        notes: String(args.notes ?? ''), kind: 'TASK' },
      select: { ...selection, projectId: true },
    });
    return task ? { success: true, task, verified: true, warnings: ['Saved in NexDo. Check reminders and connected calendar sync separately.'] } : unknown;
  }
  if (name === 'create_calendar_event') {
    const event = await prisma.calendarEvent.findUnique({
      where: { userId, syncKey: 'voice-event:' + key, deletedAt: null, title: String(args.title),
        startAt: new Date(String(args.startAt)), endAt: new Date(String(args.endAt)),
        location: String(args.location ?? ''), notes: String(args.notes ?? '') },
      select: { id: true, title: true, notes: true, location: true, startAt: true, endAt: true, timeZone: true,
        allDay: true, source: true, connectionId: true, completedAt: true },
    });
    return event ? { success: true, event, verified: true, warnings: ['Saved in NexDo. Connected calendar sync is unverified.'] } : unknown;
  }
  return unknown;
}

async function alternatives(userId: string, start: Date, end: Date) {
  const { loadScheduleContext } = await import('@/server/schedule-intelligence');
  const context = await loadScheduleContext(userId, new Date(+start - 86400000), 4, undefined, new Date());
  if (context.contextWarnings?.length) return [];
  const day = tzToday(context.timeZone, start);
  const from = new Date(Math.max(Date.now(), +startOfLocalDay(ymd(day), context.timeZone)));
  const to = startOfLocalDay(ymd(addDays(day, 1)), context.timeZone);
  const duration = +end - +start;
  if (duration <= 0 || duration > +to - +from) return [];
  const step = 15 * 60000;
  const candidates: number[] = [];
  for (const slot of availability(context, from, to).slots) {
    for (let time = Math.ceil(slot.start / step) * step; time + duration <= slot.end; time += step) {
      if (time !== +start && !explicitTimeWarnings(context, new Date(time), new Date(time + duration)).length) candidates.push(time);
    }
  }
  candidates.sort((a, b) => Math.abs(a - +start) - Math.abs(b - +start));
  const first = candidates[0];
  if (!first) return [];
  const second = candidates.find(t => (first < +start) !== (t < +start)) ?? candidates[1];
  return (second ? [first, second] : [first]).sort((a, b) => a - b).map(t => new Date(t).toISOString());
}

// A duplicate cannot be overridden. Offer other slots only after releasing
// the write lock, including when a concurrent request won the insert.
async function duplicateEvent(userId: string, start: Date, end: Date) {
  return {
    success: false, duplicate: true,
    error: 'A matching event already exists at that time. Nothing new was added.',
    message: 'Ask for a different time or cancel. Never retry this slot with a conflict override.',
    alternatives: await alternatives(userId, start, end).catch(() => []),
  };
}

export async function executeVoiceTool(userId: string, sessionId: string, callId: string, name: string, input: unknown, projectId?: string) {
  validateVoiceTool(name, input);
  if (isModuleTool(name)) return executeModuleTool(userId, `${sessionId}:${callId}`, name, input);
  if (name === 'get_current_time') {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timeZone: true } });
    return { success: true, ...voiceClock(user.timeZone) };
  }
  const args = input as Record<string, unknown>;
  if (typeof args.scheduledAt === 'string' && +new Date(args.scheduledAt) <= Date.now()) throw new Error('Schedule must be in the future');
  if (name === 'create_task' || name === 'create_calendar_event') {
    const event = name === 'create_calendar_event';
    const start = new Date(String(event ? args.startAt : args.scheduledAt));
    const key = (event ? 'voice-event:' : 'voice:') + createHash('sha256').update([userId, sessionId, callId].join(':')).digest('hex');
    if (await existingVoiceItem(prisma, userId, String(args.title), start, projectId, event, key)) {
      if (event) return duplicateEvent(userId, start, new Date(String(args.endAt)));
      return { success: false, duplicate: true, error: 'A matching task already exists at that time. Nothing new was added.' };
    }
  }
  if (['create_task', 'create_calendar_event'].includes(name) && args.allowScheduleConflict !== true) {
    const start = new Date(String(name === 'create_task' ? args.scheduledAt : args.startAt));
    const end = name === 'create_task' ? new Date(+start + Number(args.durationMin) * 60000) : new Date(String(args.endAt));
    const warnings = await checkCreationAvailability(userId, start, end, name === 'create_task' ? 'task' : 'event');
    if (warnings.length) return { success: false, requiresConfirmation: true, warnings,
      ...(name === 'create_calendar_event' ? { alternatives: await alternatives(userId, start, end).catch(() => []) } : {}),
      message: 'Explain these scheduling warnings and ask whether to create anyway. Nothing has been saved. Only after explicit agreement retry with allowScheduleConflict true.' };
  }
  if (name === 'list_categories') {
    return { success: true, categories: await prisma.category.findMany({ where: { userId }, select: { name: true, kind: true }, take: 100 }) };
  }
  if (name === 'get_recommendations') {
    const { loadScheduleContext } = await import('@/server/schedule-intelligence');
    const { buildExecutiveRecommendation } = await import('@/lib/executive-recommendations');
    const context = await loadScheduleContext(userId);
    const { recommendation } = buildExecutiveRecommendation(context, args.minutes ? 'FREE_WINDOW' : 'NEXT_ACTION', args.minutes ? { minutes: Number(args.minutes) } : {});
    return { success: true, summary: recommendation.summary, nextAction: recommendation.nextAction, assumptions: recommendation.assumptions, timeZone: recommendation.timeZone };
  }
  if (name === 'create_calendar_event') {
    const startAt = new Date(String(args.startAt)), endAt = new Date(String(args.endAt));
    if (+startAt <= Date.now() || +endAt <= +startAt || +endAt - +startAt > 7 * 86400000) throw new Error('Clarify a future start and end within seven days');
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timeZone: true } });
    const syncKey = 'voice-event:' + createHash('sha256').update(`${userId}:${sessionId}:${callId}`).digest('hex');
    const select = { id: true, title: true, notes: true, location: true, startAt: true, endAt: true, timeZone: true, allDay: true, source: true, connectionId: true, completedAt: true } as const;
    const event = await prisma.$transaction(async tx => {
      await lockVoiceWrites(tx, userId);
      if (await existingVoiceItem(tx, userId, String(args.title), startAt, null, true, syncKey)) return null;
      return tx.calendarEvent.upsert({ where: { syncKey }, update: {}, create: {
        userId, title: String(args.title), notes: String(args.notes ?? ''), startAt, endAt,
        location: String(args.location ?? ''), timeZone: user.timeZone, source: 'harbor', syncKey,
      }, select });
    }).catch(async (error) => {
      // An empty-update Prisma upsert can race another first insert. Only
      // recover this request's winning row; don't rewrite its contents.
      const target = error?.meta?.target;
      if (error?.code !== 'P2002' || !Array.isArray(target) || target.length !== 1 || target[0] !== 'syncKey') throw error;
      const saved = await prisma.calendarEvent.findUnique({ where: { syncKey, userId, deletedAt: null }, select });
      if (!saved) throw error;
      return saved;
    });
    if (!event) return duplicateEvent(userId, startAt, endAt);
    // The event is saved; a calendar write failure is reported, never allowed to undo or repeat the save.
    const calendarPush = await pushEventToExternal(userId, event.id, { skipPushed: true });
    const warning = calendarPushWarning(calendarPush);
    return { success: true, event, savedAs: 'NexDo calendar event', calendarPush, ...(warning ? { warnings: [warning] } : {}), message: `${calendarPushMessage(calendarPush)} No invitations were sent.` };
  }
  if (name === 'find_tasks') {
    const tasks = await prisma.task.findMany({ where: { userId, deletedAt: null, title: { contains: String(args.query) } }, select: selection, take: 21, orderBy: { updatedAt: 'desc' } });
    return { success: true, tasks: tasks.slice(0, 20), truncated: tasks.length > 20 };
  }
  if (name === 'find_free_time') {
    const from = new Date(String(args.from)), to = new Date(String(args.to));
    if (+to <= +from || +to - +from > 7 * 86400000) throw new Error('Use a window of at most seven days');
    const { loadScheduleContext } = await import('@/server/schedule-intelligence');
    const context = await loadScheduleContext(userId, new Date(+from - 86400000), 10, undefined, new Date());
    const slots = availability(context, from, to).slots.filter(slot => slot.end - slot.start >= Number(args.durationMin) * 60000);
    return { success: true, slots: slots.slice(0, 20).map(slot => ({ from: new Date(slot.start).toISOString(), to: new Date(slot.end).toISOString() })), warnings: context.contextWarnings, basedOn: 'Saved working hours, task durations, appointments and configured buffers', truncated: slots.length > 20 };
  }
  if (name === 'get_schedule') {
    const from = new Date(String(args.from)), to = new Date(String(args.to));
    if (+to <= +from || +to - +from > 7 * 86400000) throw new Error('Use a window of at most seven days');
    // Include tasks that began before the requested window but may still overlap it.
    const [tasks, events] = await Promise.all([
      prisma.task.findMany({ where: { userId, deletedAt: null, status: { notIn: ['CANCELLED', 'COMPLETED'] }, startAt: { gte: new Date(+from - 86400000), lt: to } }, select: selection, take: 201 }),
      listEventsInRange(userId, from, to),
    ]);
    if (tasks.length > 200 || events.length > 200) return { success: false, error: 'Window too busy; request a smaller range.' };
    const overlapping = tasks.filter(t => t.startAt && +t.startAt + t.durationMin * 60000 > +from);
    return { success: true, tasks: overlapping, events: events.map(e => ({ title: e.title, startAt: e.startAt, endAt: e.endAt })) };
  }
  let task;
  // Only a reminder the life-reminder parser recognizes stays off the connected calendar (see the push below).
  let lifeReminder = false;
  if (name === 'create_task' || name === 'create_reminder') {
    const key = 'voice:' + createHash('sha256').update(`${userId}:${sessionId}:${callId}`).digest('hex');
    const scheduledAt = new Date(String(args.scheduledAt));
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { timeZone: true } });
    const intent = name === 'create_reminder' ? parseLifeReminder(String(args.originalUserText ?? args.title), user.timeZone) : null;
    const lifeType = name === 'create_reminder' ? String(args.lifeReminderType ?? (intent?.recognized ? intent.reminderType : 'general')) : null;
    lifeReminder = Boolean(intent?.recognized);
    try {
      let replay = false;
      task = await createTask({ userId, projectId, onReplay: () => { replay = true; }, title: intent?.recognized ? intent.title : String(args.title), notes: args.notes as string | undefined, startAt: scheduledAt,
        dueAt: name === 'create_reminder' ? new Date(String(args.dueAt ?? intent?.dueDate?.toISOString() ?? args.scheduledAt)) : scheduledAt,
        reminderAt: name === 'create_reminder' ? scheduledAt : null, lifeReminderType: lifeType,
        lifeReminderConfidence: name === 'create_reminder' ? intent?.confidence || 0.9 : null,
        originalUserText: name === 'create_reminder' ? String(args.originalUserText ?? args.title) : null,
        durationMin: name === 'create_reminder' ? 5 : Number(args.durationMin), kind: name === 'create_reminder' ? 'REMINDER' : undefined, idempotencyKey: key });
      if (replay && name === 'create_task') return verifyVoiceCreation(userId, sessionId, callId, name, input, projectId);
    } catch (error) {
      if (error instanceof Error && error.message === 'VOICE_DUPLICATE') {
        return { success: false, duplicate: true, error: 'A matching task already exists at that time. Nothing new was added.' };
      }
      if (projectId && error instanceof Error && error.message === 'NOT_FOUND') {
        return { success: false, error: 'The selected folder is unavailable. No task was saved. Ask the user to reopen voice from an available folder.' };
      }
      throw error;
    }
    const rule = args.recurrence as { frequency: string; interval: number } | undefined;
    if (name === 'create_reminder' && rule) await prisma.recurrenceRule.upsert({ where: { taskId: task.id }, update: rule, create: { taskId: task.id, ...rule } });
    if (name === 'create_reminder') { inc('life_reminder_created'); if (rule) inc('life_reminder_recurring_created'); }
  } else {
    const owned = await prisma.task.findFirst({ where: { id: String(args.taskId), userId, deletedAt: null } });
    if (!owned) return { success: false, error: 'Task not found. Ask the user which task.' };
    if (name === 'update_task' && (args.scheduledAt || args.durationMin !== undefined) && args.allowScheduleConflict !== true) {
      const start = args.scheduledAt ? new Date(String(args.scheduledAt)) : owned.startAt;
      if (start) {
        const warnings = await checkCreationAvailability(userId, start, new Date(+start + Number(args.durationMin ?? owned.durationMin) * 60000), 'task', owned.id);
        if (warnings.length) return { success: false, requiresConfirmation: true, warnings, message: 'No changes saved. Explain the warnings and ask before retrying with allowScheduleConflict true.' };
      }
    }
    if (name === 'complete_task') {
      try { task = owned.status === 'COMPLETED' ? owned : await completeTask(userId, owned.id, args.allowScheduleConflict === true); }
      catch (error) { if (error instanceof ScheduleWarning) return { success: false, requiresConfirmation: true, warnings: error.warnings, message: 'The next repeating occurrence has a conflict. Nothing changed. Ask before retrying with allowScheduleConflict true.' }; throw error; }
    }
    else if (name === 'delete_task') task = await deleteTask(userId, owned.id);
    else {
      if (Object.keys(args).length === 1) return { success: false, error: 'No changes supplied.' };
      task = owned;
      if (args.title !== undefined || args.notes !== undefined || args.durationMin !== undefined) task = await updateTask(userId, owned.id, {
        ...(args.title !== undefined ? { title: String(args.title) } : {}), ...(args.notes !== undefined ? { notes: String(args.notes) } : {}), ...(args.durationMin !== undefined ? { durationMin: Number(args.durationMin) } : {}),
      });
      if (args.scheduledAt) task = await scheduleTask(userId, owned.id, new Date(String(args.scheduledAt)), Number(args.durationMin ?? owned.durationMin));
      if (args.recurrence === null) await prisma.recurrenceRule.deleteMany({ where: { taskId: owned.id, task: { userId } } });
    }
  }
  const warnings: string[] = [];
  if (args.categoryName && ['create_task', 'create_reminder', 'update_task'].includes(name)) {
    try {
      const name = String(args.categoryName);
      const categories = await prisma.category.findMany({ where: { userId }, take: 100 });
      const category = categories.find(c => c.name.toLocaleLowerCase() === name.toLocaleLowerCase())
        ?? await prisma.category.create({ data: { userId, name } });
      task = await prisma.task.update({ where: { id: task.id, userId }, data: { categoryId: category.id } });
    } catch { warnings.push('Task saved, but its category could not be assigned.'); }
  }
  if (name === 'create_reminder') {
    const fireAt = new Date(String(args.scheduledAt));
    try {
      await scheduleRequestedReminder(userId, task.id, fireAt, Boolean(task.critical));
    } catch { warnings.push('Task saved, but its requested reminder could not be set.'); }
  }
  // A reminder failure must not disguise a successful task save as an unsaved task.
  let reminderWarning: string | undefined;
  if (name === 'create_task' && task.startAt && !task.reminderAt) {
    try { await scheduleDefaultReminders(userId, task.id, task.startAt, Boolean(task.critical)); }
    catch { reminderWarning = 'Task saved, but reminder setup failed. Check the task reminders.'; }
  }
  if (name === 'delete_task' || name === 'complete_task') await prisma.reminder.deleteMany({ where: { taskId: task.id, userId, status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] } } });
  // Preserve the existing task workflow's configured calendar sync and replanning.
  // A downstream failure must not invite a duplicate task creation.
  // Calendar sync follows the manual task route (src/app/api/tasks/route.ts:81), which pushes every
  // timed task except a RECOGNIZED life reminder. The voice model may call create_reminder for a plain
  // timed task ("call Damien at 10"); skipping every create_reminder kept such a task out of the
  // connected calendar although the same words typed into New Task reached it.
  if (!lifeReminder) try { await pushTaskToExternal(userId, task.id); } catch { warnings.push('Task saved, but connected calendar sync failed.'); }
  try { await generateReplanProposal(userId); } catch { warnings.push('Task saved, but schedule suggestions could not refresh.'); }
  return { success: true, warnings, task: { id: task.id, projectId: task.projectId, title: task.title, status: task.status, priority: task.priority, durationMin: task.durationMin, startAt: task.startAt, dueAt: task.dueAt }, reminderWarning };
}
