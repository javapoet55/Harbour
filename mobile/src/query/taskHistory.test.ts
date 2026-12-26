import { QueryClient, QueryObserver } from '@tanstack/react-query';

import type { NexdoTask, TaskHistory, TasksResponse } from '../api';
import { ApiError } from '../api/client';
import { queryKeys } from './keys';
import { noteWrite, resetRevisions } from './taskRevision';

const mockTasks = jest.fn();
const mockHistory = jest.fn();
jest.mock('../api', () => ({
  ...jest.requireActual('../api'),
  endpoints: { tasks: (...args: unknown[]) => mockTasks(...args), taskHistory: (...args: unknown[]) => mockHistory(...args) },
}));

import { loadTasks, mergeTasks, sortTasks, withHistory } from './taskHistory';
import { applySaved, replaceTask } from './useTasks';

const KEY = queryKeys.tasks.all();
const task = (id: string, overrides: Partial<NexdoTask> = {}): NexdoTask => ({ id, title: id, status: 'PLANNED', priority: 'MEDIUM', durationMin: 30, ...overrides });
const done = (id: string, updatedAt: string, overrides: Partial<NexdoTask> = {}) => task(id, { status: 'COMPLETED', updatedAt, ...overrides });
const note = (total: number, latest: string | null, labels = 'L'): TaskHistory => ({ total, latest, labels });
const page = (tasks: NexdoTask[], history: TaskHistory, nextCursor: string | null = null) => ({ tasks, nextCursor, history });

const T1 = '2026-09-01T00:00:00.000Z';
const T2 = '2026-09-02T00:00:00.000Z';
const T3 = '2026-09-03T00:00:00.000Z';

const stops: (() => void)[] = [];
/** The query as a mounted screen runs it. */
function open(cached?: TasksResponse) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity, staleTime: Infinity } } });
  if (cached) queryClient.setQueryData(KEY, cached);
  const observer = new QueryObserver<TasksResponse>(queryClient, { queryKey: KEY, queryFn: () => loadTasks(queryClient) });
  const seen: TasksResponse[] = [];
  stops.push(observer.subscribe((result) => result.data && result.data !== seen.at(-1) && seen.push(result.data)), () => queryClient.clear());
  const data = () => queryClient.getQueryData<TasksResponse>(KEY);
  return { queryClient, observer, seen, data, ids: () => data()?.tasks.map((item) => item.id) };
}
const settle = async (ms = 50) => {
  await jest.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  jest.useFakeTimers();
  resetRevisions();
  mockTasks.mockReset();
  mockHistory.mockReset();
});
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  jest.useRealTimers();
});

describe('order and merging', () => {
  it('keeps the server’s order: status, then due date with undated tasks last', () => {
    const list = [task('p-none'), done('c-late', T1, { dueAt: T3 }), task('p-late', { dueAt: T2 }), task('i', { status: 'IN_PROGRESS' }), task('p-early', { dueAt: T1 }), done('c-early', T1, { dueAt: T1 }), done('c-none', T1)];
    expect(sortTasks(list).map((item) => item.id)).toEqual(['c-early', 'c-late', 'c-none', 'i', 'p-early', 'p-late', 'p-none']);
  });

  it('keeps the later version of a task found in both halves', () => {
    expect(mergeTasks([task('a', { updatedAt: T2 })], [done('a', T1)])[0].status).toBe('PLANNED');
    expect(mergeTasks([task('a', { updatedAt: T1 })], [done('a', T2)])[0].status).toBe('COMPLETED');
  });
});

describe('first load', () => {
  it('shows the open tasks at once, then adds every page of history in the old order', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open')], timeZone: 'UTC', history: note(2, T2) });
    mockHistory.mockResolvedValueOnce(page([done('new', T2)], note(2, T2), 'next')).mockResolvedValueOnce(page([done('old', T1)], note(2, T2)));
    const { seen, data, ids } = open();
    await settle();

    expect(seen[0]).toMatchObject({ historyPending: true, tasks: [{ id: 'open' }] });
    expect(ids()).toEqual(['new', 'old', 'open']);
    expect(data()?.historyPending).toBeUndefined();
    expect(data()?.history).toEqual(note(2, T2));
    expect(mockHistory.mock.calls.map(([args]) => args)).toEqual([{ since: undefined, cursor: null }, { since: undefined, cursor: 'next' }]);
    expect(mockTasks).toHaveBeenCalledTimes(1);
  });

  it('takes a server that does not know scope at its word: that is the whole list', async () => {
    mockTasks.mockResolvedValue({ tasks: [done('d', T1), task('open')], timeZone: 'UTC' });
    const { data, ids } = open();
    await settle();
    expect(ids()).toEqual(['d', 'open']);
    expect(data()?.historyPending).toBeUndefined();
    expect(mockHistory).not.toHaveBeenCalled();
  });

  it('asks for no history when there is none', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open')], timeZone: 'UTC', history: note(0, null) });
    const { data } = open();
    await settle();
    expect(data()?.historyPending).toBeUndefined();
    expect(mockHistory).not.toHaveBeenCalled();
  });

  it('keeps the open tasks when the history fails after its retries, and Retry reads it again', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open')], timeZone: 'UTC', history: note(1, T1) });
    mockHistory.mockRejectedValue(new ApiError({ status: 500, message: 'down' }));
    const { data, ids, observer } = open();
    await settle(10_000);
    expect(mockHistory).toHaveBeenCalledTimes(3);
    expect(ids()).toEqual(['open']);
    expect(data()).toMatchObject({ historyPending: true, historyFailed: true });
    expect(observer.getCurrentResult().isError).toBe(false);

    mockHistory.mockResolvedValue(page([done('d', T1)], note(1, T1)));
    await observer.refetch();
    await settle();
    expect(ids()).toEqual(['d', 'open']);
  });

  it('keeps what was saved, and does not bring back what was deleted, while the history was loading', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('a', { updatedAt: T1 })], timeZone: 'UTC', history: note(2, T2) });
    let answer: (value: unknown) => void = () => undefined;
    mockHistory.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { queryClient, ids, data } = open();
    await settle();

    replaceTask(queryClient, done('a', T3, { title: 'Done here' }));
    expect(data()?.historyPending).toBe(true);
    noteWrite('gone');
    answer(page([done('gone', T2), done('kept', T1)], note(2, T2)));
    await settle();
    expect(ids()?.sort()).toEqual(['a', 'kept']);
    expect(data()?.tasks.find((item) => item.id === 'a')?.title).toBe('Done here');
  });

  it('writes nothing back after the cache was cleared by a sign-out', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open')], timeZone: 'UTC', history: note(1, T1) });
    let answer: (value: unknown) => void = () => undefined;
    mockHistory.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { queryClient, data } = open();
    await settle();
    queryClient.clear();
    answer(page([done('d', T1)], note(1, T1)));
    await settle();
    expect(data()).toBeUndefined();
  });

  it('reads the open tasks once more when the history changed after them', async () => {
    mockTasks
      .mockResolvedValueOnce({ tasks: [task('a')], timeZone: 'UTC', history: note(2, T2) })
      // Reopened on another device between the two requests.
      .mockResolvedValue({ tasks: [task('a'), task('reopened', { updatedAt: T3 })], timeZone: 'UTC', history: note(1, T1) });
    mockHistory.mockResolvedValue(page([done('d', T1)], note(1, T1)));
    const { ids } = open();
    await settle();
    expect(ids()).toEqual(['d', 'a', 'reopened']);
    expect(mockTasks).toHaveBeenCalledTimes(2);
    expect(mockHistory).toHaveBeenCalledTimes(1);
  });
});

describe('later loads', () => {
  const cached: TasksResponse = { tasks: [done('d1', T1), done('d2', T2), task('open')], timeZone: 'UTC', history: note(2, T2) };

  it('makes no history request while nothing finished has changed', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open', { title: 'Renamed' }), task('more')], timeZone: 'UTC', history: note(2, T2) });
    const { observer, ids, data } = open(cached);
    await observer.refetch();
    expect(ids()).toEqual(['d1', 'd2', 'open', 'more']);
    expect(data()?.tasks[2].title).toBe('Renamed');
    expect(mockHistory).not.toHaveBeenCalled();
  });

  it('fetches only what changed since, and never shows half a list', async () => {
    mockTasks.mockResolvedValue({ tasks: [], timeZone: 'UTC', history: note(3, T3) });
    mockHistory.mockResolvedValue(page([done('open', T3), done('d2', T2)], note(3, T3)));
    const { observer, ids, seen } = open(cached);
    await observer.refetch();
    expect(mockHistory.mock.calls).toEqual([[{ since: T2, cursor: null }]]);
    expect(ids()).toEqual(['d1', 'd2', 'open']);
    expect(seen.every((data) => !data.historyPending && data.tasks.length === 3)).toBe(true);
  });

  it('reads everything again when the count shows a finished task was deleted elsewhere', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open')], timeZone: 'UTC', history: note(1, T2) });
    mockHistory.mockResolvedValue(page([done('d2', T2)], note(1, T2)));
    const { observer, ids } = open(cached);
    await observer.refetch();
    expect(mockHistory.mock.calls.map(([args]) => args.since)).toEqual([T2, undefined]);
    expect(ids()).toEqual(['d2', 'open']);
  });

  it('reads everything again when a folder, category or tag was renamed', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('open')], timeZone: 'UTC', history: note(2, T2, 'renamed') });
    mockHistory.mockResolvedValue(page([done('d2', T2), done('d1', T1)], note(2, T2, 'renamed')));
    const { observer } = open(cached);
    await observer.refetch();
    expect(mockHistory.mock.calls).toEqual([[{ since: undefined, cursor: null }]]);
  });

  it('still updates the open tasks when the history fails, and asks again next time', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('fresh')], timeZone: 'UTC', history: note(3, T3) });
    mockHistory.mockRejectedValue(new ApiError({ status: 500, message: 'down' }));
    const { observer, ids, data } = open(cached);
    await observer.refetch();
    expect(ids()).toEqual(['d1', 'd2', 'fresh']);
    expect(data()?.history).toEqual(note(2, T2));
    expect(observer.getCurrentResult().isError).toBe(false);
  });

  it('hands a lost session to the query, which signs the app out', async () => {
    mockTasks.mockResolvedValue({ tasks: [], timeZone: 'UTC', history: note(3, T3) });
    mockHistory.mockRejectedValue(new ApiError({ status: 401, code: 'SIGNED_OUT', message: 'Sign in' }));
    const { observer } = open(cached);
    expect((await observer.refetch()).error).toMatchObject({ code: 'SIGNED_OUT' });
  });

  it('refuses a list older than a save made while it was loading', async () => {
    let answer: (value: unknown) => void = () => undefined;
    mockTasks.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { queryClient, observer, data } = open(cached);
    const loading = observer.refetch();
    applySaved(queryClient, { task: task('open', { title: 'Saved' }), full: true });
    answer({ tasks: [task('open', { title: 'Before' })], timeZone: 'UTC', history: note(2, T2) });
    await loading;
    expect(data()?.tasks.find((item) => item.id === 'open')?.title).toBe('Saved');
  });
});

describe('withHistory', () => {
  const query = (data: TasksResponse | undefined, isError = false) => ({ data, isLoading: data === undefined, isError });
  const pending: TasksResponse = { tasks: [task('open')], history: note(1, T1), historyPending: true };

  it('shows open tasks at once, and waits for the history only where finished tasks are shown', () => {
    expect(withHistory(query(pending), false)).toEqual({ data: pending, isLoading: false, isError: false });
    expect(withHistory(query(pending), true)).toEqual({ data: undefined, isLoading: true, isError: false });
    expect(withHistory(query({ ...pending, historyFailed: true }), true)).toEqual({ data: undefined, isLoading: false, isError: true });
  });
});

describe('applySaved', () => {
  const recurring = { frequency: 'WEEKLY', interval: 1 } as NexdoTask['recurrence'];

  it('takes a full answer as it is, with the next occurrence in its place, and reads nothing again', async () => {
    const { queryClient, ids, data } = open({ tasks: [task('t', { recurrence: recurring, waitingOn: 'Ada' }), task('z', { dueAt: T3 })], timeZone: 'UTC', history: note(0, null) });
    applySaved(queryClient, { task: done('t', T2, { recurrence: recurring }), full: true, next: task('t2', { dueAt: T2 }) }, true);
    await settle();
    expect(ids()).toEqual(['t', 't2', 'z']);
    expect(data()?.tasks[0].waitingOn).toBeUndefined();
    expect(data()?.history).toEqual(note(0, null));
    expect(mockTasks).not.toHaveBeenCalled();
  });

  it('reads the list again after a plain answer, as before', async () => {
    mockTasks.mockResolvedValue({ tasks: [task('t2')], timeZone: 'UTC' });
    const { queryClient, ids } = open({ tasks: [task('t', { recurrence: recurring })], timeZone: 'UTC' });
    applySaved(queryClient, { task: done('t', T2) }, true);
    await settle();
    expect(mockTasks).toHaveBeenCalledTimes(1);
    expect(ids()).toEqual(['t2']);
  });
});
