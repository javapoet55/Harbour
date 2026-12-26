import { z } from 'zod';
import { availability } from '@/lib/availability';
import { analyzeSchedule } from '@/lib/schedule-intelligence';
import { addDays, formatTime, startOfLocalDay, tzToday, ymd } from '@/lib/time';
import { prisma } from './db';
import { clean, type BriefCard, type BriefFacts } from './live-brief';
import { loadScheduleContext, type ScheduleContext } from './schedule-intelligence';

export const personal = z
  .object({
    mode: z.enum(['morning', 'evening', 'weekly']),
    style: z.enum(['warm', 'direct', 'coach']),
    learnHours: z.boolean(),
    since: z.string().datetime().optional(),
  })
  .strict();
type Preferences = z.infer<typeof personal>;

export const speakingStyle = {
  warm: 'Be warm and conversational. Use natural transitions.',
  direct: 'Be direct. Lead with the most important fact. Use short sentences and skip small talk.',
  coach: 'Be an encouraging coach. Offer one actionable idea and ask one reflective question when planning.',
};
export const focus = {
  morning: 'Start with the next commitment and urgent work. Ask which priority to tackle first.',
  evening:
    'Recap completed and unfinished work, then tomorrow’s first commitment. Ask what should carry over.',
  weekly:
    'Plan the next seven days. Point out the busiest day and a deadline if known. Ask for one outcome, then help find a time using read_schedule. Never schedule a whole plan at once.',
};

const day = (date: Date, zone: string) => ymd(tzToday(zone, date));
const local = (date: Date, zone: string) => day(date, zone) + ' ' + formatTime(date, zone);

// No raw work history is persisted here or passed to the conversational provider.
// Require repeated evidence across separate days before preferring a time window.
async function preferredHours(owner: string, zone: string, now: Date) {
  const sessions = await prisma.taskWorkSession.findMany({
    where: {
      userId: owner,
      startedAt: { gte: new Date(+now - 42 * 86400000), lt: now },
      endedAt: { not: null, lte: now },
      durationMin: { gte: 5 },
      task: { userId: owner, deletedAt: null },
    },
    select: { startedAt: true },
    orderBy: { startedAt: 'desc' },
    take: 500,
  });
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' });
  const bins = new Map<number, Set<string>>();
  for (const { startedAt } of sessions) {
    const hour = Number(clock.format(startedAt));
    const dates = bins.get(hour) ?? new Set<string>();
    dates.add(day(startedAt, zone));
    bins.set(hour, dates);
  }
  const best = [...bins].sort((a, b) => b[1].size - a[1].size)[0];
  if (!best || best[1].size < 3) return null;
  return { matches: (date: number) => Number(clock.format(date)) === best[0] };
}

async function changes(
  owner: string,
  zone: string,
  since: string,
  now: Date,
  until: Date,
): Promise<{ key: string; card: BriefCard }[]> {
  const previous = new Date(since);
  if (+previous >= +now) return [];
  const where = { userId: owner, updatedAt: { gt: previous, lte: now } };
  const select = {
    id: true,
    title: true,
    createdAt: true,
    updatedAt: true,
    deletedAt: true,
    startAt: true,
    completedAt: true,
  };
  const [tasks, events] = await Promise.all([
    prisma.task.findMany({
      where: {
        ...where,
        kind: 'TASK',
        OR: [
          { priority: { in: ['HIGH', 'CRITICAL'] } },
          { critical: true },
          { completedAt: { gt: previous } },
          { dueAt: { lt: until } },
          { startAt: { gte: previous, lt: until } },
        ],
      },
      select: { ...select, dueAt: true, priority: true, critical: true },
      orderBy: { updatedAt: 'desc' },
      take: 25,
    }),
    prisma.calendarEvent.findMany({
      where: {
        ...where,
        startAt: { lt: until },
        endAt: { gt: now },
        OR: [{ connectionId: null }, { connection: { visible: true } }],
      },
      select: { ...select, externalId: true, allDay: true },
      orderBy: { updatedAt: 'desc' },
      take: 25,
    }),
  ]);
  const linked = events.length
    ? await prisma.task.findMany({
        where: {
          userId: owner,
          OR: [
            { calendarEventId: { in: events.map((e) => e.id) } },
            { externalEventId: { in: events.flatMap((e) => (e.externalId ? [e.externalId] : [])) } },
          ],
        },
        select: { calendarEventId: true, externalEventId: true },
      })
    : [];
  const visible = events.filter(
    (e) =>
      !linked.some((t) => t.calendarEventId === e.id || (e.externalId && t.externalEventId === e.externalId)),
  );
  return [...visible, ...tasks]
    .map((item) => {
      const task = 'dueAt' in item;
      const important = task && (item.critical || ['HIGH', 'CRITICAL'].includes(item.priority));
      const removed = !!item.deletedAt;
      const label = removed
        ? 'Removed'
        : item.completedAt
          ? 'Completed'
          : item.createdAt > previous
            ? 'Added'
            : 'Updated';
      const at = item.startAt ?? (task ? item.dueAt : null);
      const when =
        !removed && !item.completedAt && at
          ? (task && !item.startAt ? ' · Due ' : ' · ') +
            (!task && item.allDay ? day(at, zone) + ' all day' : local(at, zone))
          : '';
      return {
        key: (task ? 'task:' : 'event:') + item.id,
        score: important || removed ? 2 : task ? 0 : 1,
        time: +item.updatedAt,
        card: { title: 'Since last brief · ' + label, detail: clean(item.title).slice(0, 70) + when },
      };
    })
    .sort((a, b) => b.score - a.score || b.time - a.time)
    .slice(0, 2);
}

function suggest(
  context: ScheduleContext,
  from: Date,
  until: Date,
  hours: Awaited<ReturnType<typeof preferredHours>>,
): BriefCard {
  if (context.contextWarnings.length)
    return {
      title: 'Before planning',
      detail: 'Review calendar sync and linked tasks before choosing a time.',
    };
  const { priorities, today } = analyzeSchedule(from > context.now ? { ...context, now: from } : context);
  const slots = availability(
    {
      ...context,
      tasks: context.tasks.map((t) => ({
        ...t,
        durationMin: Math.max(t.calendarDurationMin, t.durationMin),
      })),
    },
    from,
    until,
  ).slots;
  const times = (minutes: number, due?: Date | null) =>
    slots.flatMap((slot) => {
      const result: number[] = [];
      const end = due && due > from ? Math.min(slot.end, +due) : slot.end;
      for (let at = Math.ceil(slot.start / 900000) * 900000; at + minutes * 60000 <= end; at += 900000)
        result.push(at);
      return result;
    });
  const candidates = priorities
    .map((p) => context.tasks.find((t) => t.id === p.taskId))
    .filter(
      (t) =>
        t &&
        !t.startAt &&
        !t.dependencyBlocked &&
        ['INBOX', 'PLANNED', 'IN_PROGRESS'].includes(t.status) &&
        t.kind === 'TASK' &&
        !context.protectedTaskIds.includes(t.id),
    );
  for (const task of candidates) {
    if (!task) continue;
    const minutes = Math.min(60, Math.max(5, task.durationMin));
    const options = times(minutes, task.dueAt);
    if (!options.length) continue;
    const preferred =
      hours &&
      options.find(
        (at) =>
          hours.matches(at) &&
          day(new Date(at), context.timeZone) === day(new Date(options[0]), context.timeZone),
      );
    return {
      title: preferred ? 'Suggested · usual focus hour' : 'Suggested focus block',
      detail:
        clean(task.title).slice(0, 60) +
        ' · ' +
        minutes +
        ' min · ' +
        local(new Date(preferred || options[0]), context.timeZone),
    };
  }
  if (hours) {
    const at = times(25).find((t) => hours.matches(t));
    if (at)
      return {
        title: 'Suggested · usual focus hour',
        detail: 'Protect 25 minutes at ' + local(new Date(at), context.timeZone),
      };
  }
  return { title: clean(today.recommendation.title), detail: clean(today.recommendation.explanation) };
}

export async function personalFacts(
  owner: string,
  zone: string,
  prefs: Preferences,
  now = new Date(),
): Promise<BriefFacts> {
  const days = { morning: 1, evening: 2, weekly: 7 }[prefs.mode];
  const midnight = (offset: number) => startOfLocalDay(ymd(addDays(tzToday(zone, now), offset)), zone);
  const until = midnight(days);
  const [context, history, hours] = await Promise.all([
    loadScheduleContext(owner, now, days, undefined, now),
    prefs.since ? changes(owner, zone, prefs.since, now, midnight(14)) : [],
    prefs.learnHours ? preferredHours(owner, zone, now) : null,
  ]);
  if (context.timeZone !== zone) throw Error('ZONE_CHANGED');
  const { today } = analyzeSchedule(context);
  const cards: BriefCard[] = [];
  const highlights = history.map((row) => row.card);
  const highlighted = new Set(history.map((row) => row.key));
  const add = (title: string, detail: string) => cards.push({ title: clean(title), detail: clean(detail) });
  const open = context.tasks.filter(
    (t) => !t.deletedAt && ['INBOX', 'PLANNED', 'IN_PROGRESS', 'WAITING'].includes(t.status),
  );
  const due = open
    .filter((t) => t.dueAt && t.dueAt >= now && t.dueAt < until)
    .sort((a, b) => +a.dueAt! - +b.dueAt!);
  if (prefs.mode === 'weekly') {
    const loads = Array.from({ length: 7 }, (_, i) => {
      const start = midnight(i),
        end = midnight(i + 1);
      const scheduled = open.filter((t) => t.startAt && t.startAt >= start && t.startAt < end).length;
      const meetings = context.events.filter((e) => e.startAt < end && e.endAt > start).length;
      return { date: day(start, zone), count: scheduled + meetings };
    }).sort((a, b) => b.count - a.count);
    add('Next seven days', due.length + ' deadlines · ' + today.overdue + ' already overdue');
    cards.push(...highlights);
    if (loads[0].count) add('Busiest day', loads[0].date + ' · ' + loads[0].count + ' scheduled items');
    for (const task of due
      .filter((t) => !highlighted.has('task:' + t.id) || (t.startAt && +t.startAt !== +t.dueAt!))
      .slice(0, 3))
      add(task.title, 'Due ' + local(task.dueAt!, zone));
    for (const item of loads.slice(1).filter((i) => i.count)) add(item.date, item.count + ' scheduled items');
  } else if (prefs.mode === 'evening') {
    const tomorrow = midnight(1);
    const completed = context.tasks.filter(
      (t) => !t.deletedAt && t.completedAt && t.completedAt >= context.from && t.completedAt <= now,
    ).length;
    add(
      'Today’s recap',
      completed + ' completed · ' + today.tasks + ' open today · ' + today.overdue + ' overdue',
    );
    cards.push(...highlights);
    const first = [...context.events, ...open]
      .filter((i) => i.startAt && i.startAt >= tomorrow && i.startAt < until)
      .sort((a, b) => +a.startAt! - +b.startAt!)[0];
    if (first && !highlighted.has(('allDay' in first ? 'event:' : 'task:') + first.id))
      add(
        'Tomorrow · ' + first.title,
        'allDay' in first && first.allDay ? 'All day' : formatTime(first.startAt!, zone),
      );
    for (const task of open
      .filter((t) => t.dueAt && t.dueAt < tomorrow && !highlighted.has('task:' + t.id))
      .sort((a, b) => +a.dueAt! - +b.dueAt!)
      .slice(0, 2))
      add(task.title, 'Still open · Due ' + local(task.dueAt!, zone));
    for (const task of due
      .filter((t) => t.dueAt! >= tomorrow && t.id !== first?.id && !highlighted.has('task:' + t.id))
      .slice(0, 2))
      add(task.title, 'Due tomorrow · ' + formatTime(task.dueAt!, zone));
  } else {
    add(
      'Today',
      today.appointments + ' appointments · ' + today.tasks + ' open tasks · ' + today.overdue + ' overdue',
    );
    cards.push(...highlights);
    for (const item of today.timeline.filter((i) => !i.past && !highlighted.has(i.id)).slice(0, 4))
      add(
        item.title,
        item.allDay
          ? 'All day'
          : (item.deadlineOnly ? 'Due ' : '') + formatTime(new Date(item.startAt), zone),
      );
    for (const alert of today.attention.slice(0, 2)) add(alert.label, alert.explanation);
  }
  if (prefs.learnHours && !hours)
    add(
      'Learning focus hours',
      'Need focus sessions of at least five minutes starting in the same hour on three separate days.',
    );
  const recommendation = suggest(context, prefs.mode === 'evening' ? midnight(1) : now, until, hours);
  return {
    heading: { morning: 'Morning brief', evening: 'Evening brief', weekly: 'Weekly planning' }[prefs.mode],
    localNow: local(now, zone),
    timeZone: zone,
    warnings: context.contextWarnings,
    total: cards.length + 1,
    cards: [...cards.slice(0, 11), recommendation],
  };
}
