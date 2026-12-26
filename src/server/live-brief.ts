import { blockedInput } from '@/lib/prompt-policy';
import { z } from 'zod';
import { addDays, formatTime, parseYmd, startOfLocalDay, tzToday, ymd } from '@/lib/time';
import { availability } from '@/lib/availability';
import { analyzeSchedule } from '@/lib/schedule-intelligence';
import { loadScheduleContext } from './schedule-intelligence';

const kinds = ['brief', 'schedule', 'tasks', 'overdue', 'free_time', 'conflicts', 'search'] as const;
export const lookup = z
  .object({
    kind: z.enum(kinds),
    date: z
      .string()
      .regex(/^\d{4}-\d\d-\d\d$/)
      .refine((d) => Number.isFinite(+parseYmd(d)) && ymd(parseYmd(d)) === d)
      .optional(),
    days: z.number().int().min(1).max(14).optional(),
    query: z.string().trim().min(1).max(80).optional(),
  })
  .strict()
  .refine((v) => v.kind !== 'search' || !!v.query);
export const scheduleTool = {
  type: 'function',
  name: 'read_schedule',
  description:
    'Read current NexDo facts. Use brief for today, schedule for dated items, tasks for open tasks (including unscheduled if date omitted), overdue, free_time for work-hour gaps, conflicts for overlaps, search for a title. Never edits anything.',
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: ['kind'],
    properties: {
      kind: { type: 'string', enum: kinds },
      date: { type: 'string', description: 'First local YYYY-MM-DD, defaults to today' },
      days: { type: 'integer', minimum: 1, maximum: 14 },
      query: { type: 'string', description: 'Title fragment for search' },
    },
  },
};

export type BriefCard = { title: string; detail: string };
export type BriefFacts = {
  localNow: string;
  timeZone: string;
  heading: string;
  cards: BriefCard[];
  warnings: string[];
  total: number;
};
export const clean = (s: string) =>
  blockedInput(s)
    ? 'Private item'
    : s
        .replace(/https?:\/\/\S+|\S+@\S+|[\r\n]/gi, ' ')
        .trim()
        .slice(0, 110);
export async function liveFacts(
  owner: string,
  zone: string,
  args: z.infer<typeof lookup>,
  now = new Date(),
): Promise<BriefFacts> {
  const today = ymd(tzToday(zone, now));
  const date = args.kind === 'brief' ? today : (args.date ?? today);
  const days = args.kind === 'brief' ? 1 : (args.days ?? (args.kind === 'search' ? 14 : 1));
  const from = startOfLocalDay(date, zone);
  const until = startOfLocalDay(ymd(addDays(parseYmd(date), days)), zone);
  const context = await loadScheduleContext(owner, date === today ? now : from, days, undefined, now);
  if (context.timeZone !== zone) throw Error('ZONE_CHANGED');
  const { events, tasks, contextWarnings } = context;
  const local = (d: Date) => ymd(tzToday(zone, d)) + ' ' + formatTime(d, zone);
  const cards: BriefCard[] = [];
  const add = (title: string, detail: string) =>
    cards.push({ title: clean(title) || 'Private item', detail: clean(detail) });
  const inRange = (d: Date | null) => d && d >= from && d < until;
  const open = tasks.filter((t) => ['INBOX', 'PLANNED', 'IN_PROGRESS', 'WAITING'].includes(t.status));
  const spans = [
    ...events
      .filter((e) => e.endAt > from && e.startAt < until)
      .map((e) => ({ task: null, title: e.title, start: e.startAt, end: e.endAt, allDay: e.allDay })),
    ...open.flatMap((t) =>
      t.startAt
        ? [{ task: t, title: t.title, start: t.startAt, end: new Date(+t.startAt + t.durationMin * 60000), allDay: false }]
        : [],
    ),
  ]
    .filter((s) => s.end > from && s.start < until)
    .sort((a, b) => +a.start - +b.start);
  const match = (s: string) => !args.query || s.toLowerCase().includes(args.query.toLowerCase());
  switch (args.kind) {
    case 'brief': {
      const { today: day } = analyzeSchedule(context);
      add(
        'Today',
        day.appointments + ' appointments · ' + day.tasks + ' open tasks · ' + day.overdue + ' overdue',
      );
      for (const item of day.timeline.filter((i) => !i.past).slice(0, 4))
        add(
          item.title,
          item.allDay ? 'All day' : (item.deadlineOnly ? 'Due ' : '') + formatTime(new Date(item.startAt), zone),
        );
      for (const alert of day.attention.slice(0, 2)) add(alert.label, alert.explanation);
      add(day.recommendation.title, day.recommendation.explanation);
      break;
    }
    case 'free_time': {
      if (contextWarnings.length) break;
      const start = new Date(Math.max(+now, +from));
      if (start < until)
        for (const slot of availability(context, start, until).slots)
          add(
            local(new Date(slot.start)),
            'Until ' +
              formatTime(new Date(slot.end), zone) +
              ' · ' +
              Math.floor((slot.end - slot.start) / 60000) +
              ' min',
          );
      break;
    }
    case 'conflicts':
      for (let i = 0; i < spans.length; i++) {
        const a = spans[i];
        for (let j = i + 1; j < spans.length && spans[j].start < a.end; j++) {
          const b = spans[j];
          add(a.title + ' / ' + b.title, 'Overlap · ' + local(b.start));
          if (cards.length >= 20) break;
        }
        if (cards.length >= 20) break;
      }
      break;
    case 'search':
    case 'schedule': {
      // A scheduled task can also have a deadline in this window. Keep both
      // times on its card, without collapsing different tasks with the same title.
      const scheduled = new Set<string>();
      for (const s of spans.filter((s) => match(s.title))) {
        const interval = s.allDay ? ymd(tzToday(zone, s.start)) + ' · All day' : local(s.start) + ' – ' + local(s.end);
        const due = s.task?.dueAt;
        if (s.task) scheduled.add(s.task.id);
        add(s.title, due && inRange(due) ? interval + ' · Due ' + local(due) : interval);
      }
      for (const t of open.filter((t) => !scheduled.has(t.id) && match(t.title) && inRange(t.dueAt)))
        add(t.title, 'Due ' + local(t.dueAt!));
      if (args.kind === 'search')
        for (const t of open.filter((t) => !t.startAt && !t.dueAt && match(t.title)))
          add(t.title, 'Unscheduled task');
      break;
    }
    default:
      for (const t of open
        .filter(
          (t) =>
            match(t.title) &&
            (args.kind === 'overdue'
              ? t.dueAt && t.dueAt < now
              : !args.date || inRange(t.startAt) || inRange(t.dueAt)),
        )
        .sort((a, b) => (a.dueAt?.getTime() ?? Infinity) - (b.dueAt?.getTime() ?? Infinity)))
        add(
          t.title,
          [t.priority, t.startAt && local(t.startAt), t.dueAt && 'Due ' + local(t.dueAt)]
            .filter(Boolean)
            .join(' · '),
        );
  }
  const heading = {
    brief: 'Today’s brief',
    tasks: 'Open tasks',
    schedule: 'Schedule',
    free_time: 'Open work hours',
    conflicts: 'Overlaps',
    search: 'Matches',
    overdue: 'Overdue',
  }[args.kind];
  return {
    localNow: local(now),
    timeZone: zone,
    heading,
    cards: cards.slice(0, 12),
    total: cards.length,
    warnings: contextWarnings,
  };
}
