import { z } from 'zod';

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
