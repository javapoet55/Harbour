import { z } from 'zod';

import { zonedInstant } from '../features/moments/dates';
import { dayKey } from '../lib/taskQuery';

// Never accept task defaults, tool names, conflict approval, or IDs from a plan.
const timestamp = z.string().datetime({ offset: true });
const fields = z.object({
  title: z.string().trim().min(1).max(200),
  startAt: timestamp,
  endAt: timestamp,
  location: z.string().trim().max(200).default(''),
  notes: z.string().trim().max(1000).default(''),
});
const plan = z.discriminatedUnion('action', [
  fields.extend({ action: z.literal('review') }),
  z.object({ action: z.literal('clarify'), question: z.string().trim().min(1).max(300) }),
  z.object({ action: z.literal('finish') }),
]);

export type Appointment = z.infer<typeof fields>;

export function calendarPlan(raw: unknown, now = Date.now()) {
  const parsed = plan.safeParse(raw);
  if (parsed.success) {
    const result = parsed.data;
    if (result.action !== 'review') return result;
    const start = Date.parse(result.startAt), end = Date.parse(result.endAt);
    if (start > now && end > start && end - start <= 7 * 86400000) {
      return { action: 'review' as const, event: fields.parse(result) };
    }
  }
  throw new Error('Please give the event name, future start time and duration. Nothing was saved.');
}

export function moveAppointment(event: Appointment, start: number, now = Date.now()): Appointment | undefined {
  const previous = Date.parse(event.startAt);
  if (!Number.isFinite(start) || start <= now || Math.floor(start / 60000) === Math.floor(previous / 60000)) return;
  const end = start + (Date.parse(event.endAt) - previous);
  return { ...event, startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString() };
}

export function replacementTime(event: Appointment, options: Appointment[], words: string, zone: string) {
  const hours = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
  const text = words.toLowerCase().replace(/\./g, '').replace(/\s+/g, ' ').trim().replace(/[?!,]+$/, '');
  if (/^(?:first|(?:the )?first one|option (?:one|1))$/.test(text)) return options[0];
  if (/^(?:second|(?:the )?second one|option (?:two|2))$/.test(text)) return options[1];
  const numeric = text.split(' ').map(word => hours.includes(word) ? String(hours.indexOf(word) + 1) : word).join(' ');
  const clock = /^(?:(?:at|try|make it|how about|change it to|move it to) )?(0?[1-9]|1[0-2])(?::([0-5]\d))? ?([ap]) ?m(?: instead| please)?$/.exec(numeric);
  if (!clock) return;
  const hour = Number(clock[1]) % 12 + (clock[3] === 'p' ? 12 : 0);
  const start = zonedInstant(dayKey(Date.parse(event.startAt), zone), hour, Number(clock[2] || 0), zone);
  if (start != null) return moveAppointment(event, start);
}
