import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), createTask: vi.fn(), requestedReminder: vi.fn(), recurrenceCreate: vi.fn(), replan: vi.fn() }));
vi.mock('@/server/auth', () => ({ requireUser: vi.fn(async () => ({ id: 'task-owner', timeZone: 'America/Los_Angeles' })) }));
vi.mock('@/server/db', () => ({ prisma: { task: { findMany: mocks.findMany }, recurrenceRule: { upsert: mocks.recurrenceCreate } } }));
vi.mock('@/server/tasks', () => ({ createTask: mocks.createTask }));
vi.mock('@/server/reminders', () => ({ scheduleDefaultReminders: vi.fn(), scheduleRequestedReminder: mocks.requestedReminder }));
vi.mock('@/server/availability', () => ({ requireAvailableSchedule: vi.fn() }));
vi.mock('@/server/calendar-sync', () => ({ pushTaskToExternal: vi.fn() }));
vi.mock('@/server/replanner', () => ({ generateReplanProposal: mocks.replan }));

import { GET, POST } from './route';
import { requireUser } from '@/server/auth';

describe('task list error responses', () => {
  it('returns JSON 401 for a missing or expired session without querying tasks', async () => {
    mocks.findMany.mockClear();
    vi.mocked(requireUser).mockRejectedValueOnce(new Error('UNAUTHENTICATED'));
    const response = await GET(new Request('https://example.test/api/tasks'));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'Sign in required.' });
    expect(response.headers.get('X-Request-ID')).toBeTruthy();
    expect(mocks.findMany).not.toHaveBeenCalled();
  });

  it('returns a sanitized JSON error for database failures', async () => {
    mocks.findMany.mockRejectedValueOnce(new Error('private database connection details'));
    const response = await GET(new Request('https://example.test/api/tasks'));
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Request failed.' });
  });
});

describe('task list timeline API', () => {
  beforeEach(() => { mocks.findMany.mockReset(); mocks.findMany.mockResolvedValue([]); });
  it('combines timeline and search without overwriting ownership or search conditions', async () => {
    const response = await GET(new Request('http://localhost/api/tasks?timeline=TODAY&q=proposal&priority=CRITICAL&status=COMPLETED'));
    const { where } = mocks.findMany.mock.calls[0][0];
    expect(where).toMatchObject({ userId: 'task-owner', deletedAt: null, priority: 'CRITICAL', status: 'COMPLETED' });
    expect(where.OR).toHaveLength(4);
    expect(where.OR[0]).toEqual({ title: { contains: 'proposal' } });
    expect(where.AND[0].OR).toHaveLength(2);
    expect(where.AND[0].OR[0].dueAt.gte).toBeInstanceOf(Date);
    expect(where.AND[0].OR[0].dueAt.lt).toBeInstanceOf(Date);
    expect(await response.json()).toEqual({ tasks: [], timeZone: 'America/Los_Angeles' });
  });
  it('keeps All unfiltered and includes the data required by the task editor', async () => {
    await GET(new Request('http://localhost/api/tasks?timeline=ALL'));
    const { where, include } = mocks.findMany.mock.calls[0][0];
    expect(where.AND).toEqual([{}]);
    expect(include).toMatchObject({ subtasks: true, recurrence: true, project: true });
  });
});

describe('typed smart life reminders', () => {
  it('rejects email-only manual reminders before writing a task', async () => {
    mocks.createTask.mockClear();
    const response = await POST(new Request('http://localhost/api/tasks', { method: 'POST', body: JSON.stringify({
      title: 'Water plants', startAt: '2099-01-01T16:00:00Z', reminder: true, notifyPush: false, notifyEmail: true,
    }) }));
    expect(response.status).toBe(400);
    expect(mocks.createTask).not.toHaveBeenCalled();
  });
  it('routes Quick Add through task metadata, recurrence and requested notifications', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-19T18:00:00Z'));
      mocks.createTask.mockImplementationOnce(data => ({ ...data, id: 'bill', notifyPush: true, notifyEmail: false }));
      const response = await POST(new Request('http://localhost/api/tasks', { method: 'POST', body: JSON.stringify({ title: 'Pay electricity bill on the 20th every month' }) }));
      expect(response.status).toBe(200);
      expect(mocks.createTask).toHaveBeenCalledWith(expect.objectContaining({ title: 'Pay electricity bill', lifeReminderType: 'bill', originalUserText: 'Pay electricity bill on the 20th every month' }));
      expect(mocks.recurrenceCreate).toHaveBeenCalledWith({ where: { taskId: 'bill' }, update: {}, create: expect.objectContaining({ taskId: 'bill', frequency: 'MONTHLY', interval: 1 }) });
      expect(mocks.requestedReminder).toHaveBeenCalledWith('task-owner', 'bill', new Date('2026-09-20T16:00:00Z'), false);
    } finally { vi.useRealTimers(); }
  });
});

it('combines explicit status and overdue filters instead of overwriting status', async () => {
 await GET(new Request('http://localhost/api/tasks?status=WAITING&due=OVERDUE'));
 const { where } = mocks.findMany.mock.calls.at(-1)![0];
 expect(where.status).toBe('WAITING');
 expect(where.AND).toContainEqual({ status: { notIn: ['COMPLETED', 'CANCELLED'] } });
 expect(where.dueAt.lt).toBeInstanceOf(Date);
});

it('accepts a first task with only a name and no project or calendar setup', async () => {
  mocks.createTask.mockReset();
  mocks.createTask.mockResolvedValue({ id: 'first-task', title: 'Read a book', status: 'PLANNED', startAt: null, reminderAt: null });
  const response = await POST(new Request('http://localhost/api/tasks', {
    method: 'POST', body: JSON.stringify({ title: 'Read a book' }),
  }));
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ task: { id: 'first-task', title: 'Read a book', status: 'PLANNED' } });
  expect(mocks.createTask).toHaveBeenCalledWith(expect.objectContaining({
    userId: 'task-owner', title: 'Read a book', status: 'PLANNED',
    projectId: undefined, startAt: null, dueAt: null,
  }));
});
