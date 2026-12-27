import { sharedRead, sessionGeneration } from './shared-read';
import type { AgendaTask } from './types';

/** Where finished tasks stand on the server: how many, when one last changed, and the names they show. */
type HistoryState = { total: number; latest: string | null; labels: string };
export type TaskListResult = {
  tasks: AgendaTask[];
  timeZone?: string;
  /** False when finished tasks could not be loaded, so nothing may be counted from them. */
  complete: boolean;
};

// Kept for the life of the page. `labels` belongs to one account, so another account never reuses it.
let generation = -1;
let held: { state: HistoryState; tasks: AgendaTask[] } | null = null;
let seen = new Map<string, { json: string; task: AgendaTask }>();

async function get(query: string, signal?: AbortSignal, ttl = 0) {
  const response = await sharedRead(`/api/tasks?${query}`, signal, ttl);
  if (!response.ok) throw new Error('tasks');
  return response.json();
}

/** Unchanged tasks keep their identity, so a refresh redraws only the rows that changed. */
function unchanged(tasks: AgendaTask[]) {
  const next = new Map<string, { json: string; task: AgendaTask }>();
  const result = tasks.map((task) => {
    const json = JSON.stringify(task), before = seen.get(task.id);
    const entry = before?.json === json ? before : { json, task };
    next.set(task.id, entry);
    return entry.task;
  });
  seen = next;
  return result;
}

/** The order the server lists every task in: by status, then by due date with undated tasks last. */
function together(active: AgendaTask[], finished: AgendaTask[]) {
  const open = new Set(active.map((task) => task.id));
  const text = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...active, ...finished.filter((task) => !open.has(task.id))]
    .sort((a, b) => text(a.status, b.status) || (a.dueAt === b.dueAt ? 0 : a.dueAt === null ? 1 : b.dueAt === null ? -1 : text(a.dueAt, b.dueAt)));
}

/** Every page, or with `since` only what changed from that moment on. */
async function pages(since: string | null, signal?: AbortSignal) {
  const tasks = new Map<string, AgendaTask>();
  let state: HistoryState | undefined, cursor: string | null = null;
  do {
    const page: { tasks: AgendaTask[]; nextCursor: string | null; history: HistoryState } = await get(new URLSearchParams({
      scope: 'history', limit: '500', ...(since ? { since } : {}), ...(cursor ? { cursor } : {}),
    }).toString(), signal);
    state ??= page.history;
    for (const task of page.tasks) tasks.set(task.id, task);
    cursor = page.nextCursor;
  } while (cursor);
  return { state, tasks };
}

async function finishedTasks(now: HistoryState, active: AgendaTask[], signal?: AbortSignal) {
  if (held && held.state.total === now.total && held.state.latest === now.latest && held.state.labels === now.labels) return held.tasks;
  if (held && held.state.latest && held.state.labels === now.labels) {
    const changed = await pages(held.state.latest, signal);
    const open = new Set(active.map((task) => task.id));
    const merged = new Map(held.tasks.filter((task) => !open.has(task.id)).map((task) => [task.id, task]));
    for (const [id, task] of changed.tasks) merged.set(id, task);
    // Anything deleted since does not show up as a change, so the count has to agree.
    if (changed.state && merged.size === changed.state.total && changed.state.labels === now.labels) {
      held = { state: changed.state, tasks: [...merged.values()] };
      return held.tasks;
    }
  }
  const all = await pages(null, signal);
  if (!all.state) throw new Error('tasks');
  const tasks = [...all.tasks.values()];
  // The list changed while its pages were read: use it, but read it again next time.
  held = { state: all.tasks.size === all.state.total ? all.state : { ...all.state, latest: null, total: -1 }, tasks };
  return tasks;
}

/**
 * Loads every task, open ones first. `onActive` is called with those while finished tasks are still on the
 * way, only when none are known yet. Finished tasks are kept, and later loads fetch just what changed.
 */
export async function loadTaskList({ signal, onActive, ttl }: { ttl?: number; signal?: AbortSignal; onActive?: (tasks: AgendaTask[], timeZone?: string) => void } = {}): Promise<TaskListResult> {
  if (generation !== sessionGeneration()) { clearTaskHistory(); generation = sessionGeneration(); }
  const data = await get('scope=active', signal, ttl);
  const timeZone: string | undefined = data.timeZone;
  const active = unchanged(Array.isArray(data.tasks) ? data.tasks : []);
  if (!data.history) return { tasks: active, timeZone, complete: true };
  if (held?.state.labels !== data.history.labels) onActive?.(active, timeZone);
  try {
    return { tasks: together(active, await finishedTasks(data.history, active, signal)), timeZone, complete: true };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { tasks: active, timeZone, complete: false };
  }
}

export function clearTaskHistory() { held = null; seen = new Map(); }
