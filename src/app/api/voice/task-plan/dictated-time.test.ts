import { expect, it } from 'vitest';
import { explicitTask } from './dictated-time';

const plan = (text: string) => explicitTask(text, 'America/Los_Angeles', new Date('2026-03-08T05:30:00Z'));

it('uses local time through daylight saving changes and preserves store names', () => {
  expect(plan('Create a task to buy milk at Costco tomorrow at 11:30 a.m.')).toMatchObject({
    title: 'buy milk at Costco', scheduledAt: '2026-03-08T18:30:00.000Z',
  });
  expect(plan('Call John tomorrow at 12 PM')?.scheduledAt).toBe('2026-03-08T19:00:00.000Z');
  expect(plan('Call John tomorrow at 12 AM')?.scheduledAt).toBe('2026-03-08T08:00:00.000Z');
  expect(plan('Call John tomorrow at 2:30 AM')?.action).toBe('clarify');
});

it('leaves ambiguous, multi-step and non-create requests to the planner', () => {
  for (const text of ['Buy milk tomorrow at 11', 'Buy milk and call John tomorrow at 11 AM',
    'Actually make that tomorrow at 11 AM', 'Do I buy milk tomorrow at 11 AM?',
    'Do not buy milk tomorrow at 11 AM', 'Return tomorrow at 11 AM', 'Buy milk tomorrow at 11:75 AM',
    'Buy milk tomorrow at 11 AM for 15 minutes']) expect(plan(text)).toBeUndefined();
});
