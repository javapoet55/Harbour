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
  for (const text of ['Buy milk and call John tomorrow at 11 AM',
    'Actually make that tomorrow at 11 AM', 'Do I buy milk tomorrow at 11 AM?',
    'Do not buy milk tomorrow at 11 AM', 'Return tomorrow at 11 AM', 'Buy milk tomorrow at 11:75 AM',
    'Buy milk tomorrow at 11 AM for 15 minutes']) expect(plan(text)).toBeUndefined();
});

it('understands spoken clock hours, punctuation and standalone time answers', () => {
  const pending = 'Buy groceries tomorrow at six';
  const resolve = (answer: string, prior = pending) =>
    explicitTask(answer, 'America/Los_Angeles', new Date('2026-03-08T05:30:00Z'), prior);
  for (const text of [pending, 'Buy groceries tomorrow at 6.', 'Buy groceries tomorrow at six o’clock']) {
    expect(plan(text)).toMatchObject({ action: 'clarify', scheduledAt: null, question: 'Did you mean 6 AM or 6 PM?' });
  }
  for (const text of ['PM', 'P.M.', 'six PM', '6 p m', 'in the evening', 'Six in the evening, please.']) {
    expect(resolve(text)).toMatchObject({ title: 'Buy groceries', scheduledAt: '2026-03-09T01:00:00.000Z' });
  }
  expect(resolve('Morning')).toMatchObject({ scheduledAt: '2026-03-08T13:00:00.000Z' });
  expect(resolve('PM', 'Buy milk tomorrow at 6:30')?.scheduledAt).toBe('2026-03-09T01:30:00.000Z');
  expect(plan('Create a task to buy milk tomorrow at eleven AM.')?.scheduledAt).toBe('2026-03-08T18:00:00.000Z');
  expect(plan('Call Maya tomorrow at twelve p.m.')?.scheduledAt).toBe('2026-03-08T19:00:00.000Z');
  expect(plan('Buy milk tomorrow at two AM')?.action).toBe('clarify');
  for (const text of ['No', 'Cancel', 'AM or PM', 'Yes', 'PM and call John', 'PM?', 'six']) {
    expect(resolve(text)).toBeUndefined();
  }
  expect(resolve('PM', 'Actually make it tomorrow at six')).toBeUndefined();
  expect(resolve('PM', 'Buy milk tomorrow at six AM')).toBeUndefined();
});

it('keeps simple reading and household tasks local while leaving corrections and compound tasks to the planner', () => {
  for (const title of ['Read book', 'Read a book', 'Write report', 'Study math', 'Practice piano', 'Clean kitchen', 'Wash car']) {
    expect(plan(title + ' tomorrow at 11:30 PM')).toMatchObject({
      action: 'create', title, scheduledAt: '2026-03-09T06:30:00.000Z',
    });
  }
  for (const title of ['Read it', 'Read book and call Sam', 'Read book every day', 'Read book for 20 minutes']) {
    expect(plan(title + ' tomorrow at 11:30 PM')).toBeUndefined();
  }
});
