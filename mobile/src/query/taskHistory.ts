import type { QueryClient } from '@tanstack/react-query';

import { endpoints, isApiError, type NexdoTask, type TaskHistory, type TasksResponse } from '../api';
import { shouldRetry } from './client';
import { queryKeys } from './keys';
import { claimMark, claimedSince, currentRevision, isCurrent } from './taskRevision';

/**
 * Loading the task list: what is still open first, then the finished tasks.
 *
 * Every screen reads one cached list, and still does. Only how it is filled differs: `scope=active`
 * answers with the open tasks and a note of how much history there is, when it last changed, and a
 * digest of the folder, category and tag names it shows. That note says whether the finished tasks
 * already on the device are still right, need only the newest changes, or have to be read again.
 *
 * - First load: the open tasks are published at once with `historyPending`, and the history follows
 *   page by page in the background. A view that shows finished tasks waits for it (`withHistory`).
 * - Later loads: the list on screen stays as it is until the new one is whole, so no count is ever
 *   taken from half a list. If the history cannot be read, the open tasks are still updated and the
 *   finished ones stay as they were.
 * - A server that does not know `scope` answers with everything and no note: that is the whole list.
 */

/** Finished on the server: `COMPLETED`, and `CANCELLED` without a deletion date. */
const isFinished = (task: NexdoTask) => task.status === 'COMPLETED' || task.status === 'CANCELLED';

const isNewer = (task: NexdoTask, than: NexdoTask) => (task.updatedAt ?? '') > (than.updatedAt ?? '');

/** The server's order for the whole list: status, then due date with undated tasks last. */
export function sortTasks(tasks: NexdoTask[]): NexdoTask[] {
  const due = new Map(tasks.map((task) => [task, task.dueAt ? Date.parse(task.dueAt) : Number.POSITIVE_INFINITY]));
  return [...tasks].sort((left, right) => {
    if (left.status !== right.status) return left.status < right.status ? -1 : 1;
    const a = due.get(left)!;
    const b = due.get(right)!;
    return a === b ? 0 : a - b;
  });
}

/** One list out of both halves. A task in both was changed in between: the later version stands. */
export function mergeTasks(active: NexdoTask[], finished: NexdoTask[]): NexdoTask[] {
  const byId = new Map(active.map((task) => [task.id, task]));
  for (const task of finished) {
    const other = byId.get(task.id);
    if (!other || isNewer(task, other)) byId.set(task.id, task);
  }
  return sortTasks([...byId.values()]);
}

const isWhole = (tasks: NexdoTask[], history: TaskHistory) => tasks.filter(isFinished).length === history.total;

const isSame = (a: TaskHistory, b: TaskHistory) => a.total === b.total && a.latest === b.latest && a.labels === b.labels;

/**
 * Each load whose open tasks arrive supersedes the ones started before it, so a slow history never lands
 * on top of a newer list. One that fails supersedes nothing: the history on its way still counts.
 */
const runs = new WeakMap<QueryClient, number>();
let started = 0;

class Superseded extends Error {}

const isSignedOut = (error: unknown) => isApiError(error) && error.code === 'SIGNED_OUT';

/** Every page, or every page changed since an instant. */
async function readHistory(wanted: () => boolean, since?: string): Promise<{ tasks: NexdoTask[]; history: TaskHistory }> {
  const tasks: NexdoTask[] = [];
  let history: TaskHistory | undefined;
  let cursor: string | null = null;
  do {
    if (!wanted()) throw new Superseded();
    const page = await endpoints.taskHistory({ since, cursor });
    // The first page's note: a change made while paging is then noticed by the next load.
    history ??= page.history;
    tasks.push(...page.tasks);
    cursor = page.nextCursor;
  } while (cursor);
  return { tasks, history };
}

/** `AppModel.loadTasks` (NexdoApp.swift:315-338), with its revision guard. */
export async function loadTasks(queryClient: QueryClient): Promise<TasksResponse> {
  const key = queryKeys.tasks.all();
  const run = (started += 1);
  const wanted = () => runs.get(queryClient) === run;
  const captured = currentRevision();
  const fillLater = () => void setTimeout(() => void fillHistory(queryClient, wanted), 0);

  const response = await endpoints.tasks();
  if (run > (runs.get(queryClient) ?? 0)) runs.set(queryClient, run);
  const cached = queryClient.getQueryData<TasksResponse>(key);
  if (!isCurrent(captured) && cached) {
    // A save landed while this was in flight. Its task is newer than anything in this response.
    if (cached.historyPending) fillLater();
    return cached;
  }

  const { tasks: active, timeZone, history } = response;
  if (!history) return response;
  if (history.total === 0) return { tasks: sortTasks(active), timeZone, history };

  const known = cached?.historyPending ? undefined : cached?.history;
  if (!cached || !known) {
    fillLater();
    return { tasks: sortTasks(active), timeZone, history, historyPending: true };
  }

  const finished = cached.tasks.filter(isFinished);
  let result: TasksResponse = { tasks: mergeTasks(active, finished), timeZone, history };
  if (isSame(history, known) && isWhole(result.tasks, history)) return result;

  try {
    let whole = false;
    if (known.latest && history.labels === known.labels) {
      const changes = await readHistory(wanted, known.latest);
      const byId = new Map(finished.map((task) => [task.id, task]));
      for (const task of changes.tasks) byId.set(task.id, task);
      result = { tasks: mergeTasks(active, [...byId.values()]), timeZone, history: changes.history };
      whole = changes.history.labels === known.labels && isWhole(result.tasks, changes.history);
    }
    if (!whole) {
      const all = await readHistory(wanted);
      result = { tasks: mergeTasks(active, all.tasks), timeZone, history: all.history };
    }
  } catch (error) {
    // The query's own error handling signs the app out.
    if (isSignedOut(error)) throw error;
    // The old note stays with the old finished tasks, so the next load asks again.
    result = { tasks: mergeTasks(active, finished), timeZone, history: known };
  }
  if (!isCurrent(captured)) return queryClient.getQueryData<TasksResponse>(key) ?? result;
  return result;
}

/** The first load's second half. Adds to whatever the list has become by then; never replaces a newer task. */
async function fillHistory(queryClient: QueryClient, wanted: () => boolean): Promise<void> {
  const key = queryKeys.tasks.all();
  const mark = claimMark();
  let read: Awaited<ReturnType<typeof readHistory>>;
  for (let failures = 0; ; failures += 1) {
    try {
      read = await readHistory(wanted);
      break;
    } catch (error) {
      if (!wanted()) return;
      if (!shouldRetry(failures, error)) {
        // Nothing here can sign the app out; the list's own request does, when it is refused in turn.
        if (isSignedOut(error)) void queryClient.invalidateQueries({ queryKey: key });
        queryClient.setQueryData<TasksResponse>(key, (previous) => (previous?.historyPending ? { ...previous, historyFailed: true } : previous));
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** failures));
    }
  }
  if (!wanted()) return;
  const note = queryClient.getQueryData<TasksResponse>(key)?.history;
  // An empty cache means the account signed out meanwhile: nothing is written back.
  queryClient.setQueryData<TasksResponse>(key, (previous) => {
    if (!previous?.historyPending) return previous;
    const here = new Set(previous.tasks.map((task) => task.id));
    // A task written on this device since, and no longer in the list, was deleted.
    const finished = read.tasks.filter((task) => here.has(task.id) || !claimedSince(task.id, mark));
    return { tasks: mergeTasks(previous.tasks, finished), timeZone: previous.timeZone, history: read.history };
  });
  // The finished tasks changed after the open ones were read, so one may have moved from one half to the
  // other. The open ones are read once more; the history is on the device now and is not.
  if (note && !isSame(note, read.history)) void queryClient.invalidateQueries({ queryKey: key });
}

/**
 * The list as a view may show it. One that shows or counts finished tasks (`needed`) has nothing to
 * show until they have arrived: it is loading, as it is before any task has, or it failed.
 */
export function withHistory(query: { data: TasksResponse | undefined; isLoading: boolean; isError: boolean }, needed: boolean) {
  const waiting = needed && query.data?.historyPending === true;
  const failed = waiting && query.data?.historyFailed === true;
  return {
    data: waiting ? undefined : query.data,
    isLoading: query.isLoading || (waiting && !failed && !query.isError),
    isError: query.isError || failed,
  };
}
