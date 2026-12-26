import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { endpoints, isApiError, type NexdoTask, type TaskCreateInput, type TaskResponse, type TasksResponse } from '../api';
import { queryKeys } from './keys';
import { loadTasks, sortTasks } from './taskHistory';
import { bumpRevision, claim, isNewest, noteWrite } from './taskRevision';

/**
 * Task data layer. Ports `AppModel`'s task methods (ios/App/NexdoApp.swift:309-560).
 *
 * Swift fetches the WHOLE list once and filters on the device, so there is one query key for tasks
 * and no per-filter key: `src/lib/taskQuery.ts` does the filtering. That is what makes the date-pill
 * counts consistent with the list, since both come from the same array.
 */

/** The conflict the server raises on a double-booked slot, and the decision the person makes about it. */
export type ScheduleConflict = {
  /** The warnings, already split the way Swift joins them for its alert (NexdoApp.swift:93). */
  warnings: string[];
  /** "Save anyway": retry the identical request with `allowScheduleConflict: true`. */
  confirm: () => void;
  /** "Keep previous schedule": abandon the write. */
  cancel: () => void;
};

/**
 * `AppModel.scheduleRequest` (NexdoApp.swift:73-85).
 *
 * The server answers a double-booking with 409 `SCHEDULE_WARNING`. Swift presents an alert and, only
 * on "Save anyway", repeats the SAME request with `allowScheduleConflict: true` merged into the body.
 * React Native has no synchronous alert that returns a decision, so the promise is parked here and
 * handed to the caller as `ScheduleConflict`; resolving it resumes or abandons the original call.
 */
export function scheduleRequest<T>(
  send: (body: Record<string, unknown>) => Promise<T>,
  body: Record<string, unknown>,
  onConflict: (conflict: ScheduleConflict) => void,
): Promise<T> {
  return send(body).catch((error: unknown) => {
    if (!isApiError(error) || error.code !== 'SCHEDULE_WARNING') throw error;
    return new Promise<T>((resolve, reject) => {
      onConflict({
        warnings: error.warnings ?? [error.message],
        confirm: () => resolve(send({ ...body, allowScheduleConflict: true })),
        // Swift throws `CancellationError`, which `perform` swallows without an alert.
        cancel: () => reject(new ScheduleConflictCancelled()),
      });
    });
  });
}

/** The "Keep previous schedule" outcome. Swift's `CancellationError`: not an error to show. */
export class ScheduleConflictCancelled extends Error {
  constructor() {
    super('Schedule change cancelled.');
    Object.setPrototypeOf(this, ScheduleConflictCancelled.prototype);
    this.name = 'ScheduleConflictCancelled';
  }
}

export function isConflictCancelled(error: unknown): boolean {
  return error instanceof ScheduleConflictCancelled;
}

/**
 * The whole task list. `AppModel.loadTasks` (NexdoApp.swift:315-338).
 *
 * The revision guard lives in `queryFn` (`loadTasks`) rather than in a `select`, because the point is to stop a
 * stale response being WRITTEN to the cache at all: returning the cached value leaves the newer
 * mutation result in place.
 *
 * The options are separate from the hook so a caller that only wants to WATCH the cached list can
 * reuse the same definition with `enabled: false`. A bare `useQuery({ queryKey })` cannot: TanStack
 * logs "No queryFn was passed as an option" for any query created without one, `enabled` or not.
 */
export function tasksQueryOptions(queryClient: QueryClient) {
  return {
    queryKey: queryKeys.tasks.all(),
    queryFn: () => loadTasks(queryClient),
  };
}

export function useTasks() {
  const queryClient = useQueryClient();
  return useQuery(tasksQueryOptions(queryClient));
}

/** One task out of the cached list, so opening the editor never issues a second request. */
export function useTask(id: string | undefined): NexdoTask | undefined {
  const { data } = useTasks();
  return id ? data?.tasks.find((task) => task.id === id) : undefined;
}

/** The open tasks are here and the finished ones are not yet, so a task may be missing for now. */
export function useTaskHistoryLoading(): boolean {
  const { data } = useTasks();
  return data?.historyPending === true && data.historyFailed !== true;
}

/**
 * `AppModel.replaceTask` (NexdoApp.swift:537-558).
 *
 * A PATCH response omits the relations the list include carries, so the previous category, subtasks
 * and recurrence are kept until a canonical GET replaces them. Losing them would blank the category
 * badge on every completed task. A `full` answer omits nothing, so it stands as it is, in the place
 * the list would give it.
 */
export function replaceTask(queryClient: QueryClient, incoming: NexdoTask, full = false): void {
  bumpRevision();
  queryClient.setQueryData<TasksResponse>(queryKeys.tasks.all(), (previous) => {
    const tasks = previous?.tasks ?? [];
    const old = tasks.find((task) => task.id === incoming.id);
    const merged: NexdoTask = full ? incoming : {
      ...incoming,
      category: incoming.category ?? old?.category ?? null,
      subtasks: incoming.subtasks ?? old?.subtasks ?? null,
      recurrence: incoming.recurrence ?? old?.recurrence ?? null,
    };
    const next = old ? tasks.map((task) => (task.id === merged.id ? merged : task)) : [...tasks, merged];
    return { ...previous, tasks: full ? sortTasks(next) : next, timeZone: previous?.timeZone ?? null };
  });
}

/**
 * Put a write's answer in the list, with the next occurrence it created if any. When the server sent
 * the task without everything the list shows, or `reload` says the list may hold more than that, the
 * list is read again, as it always was.
 */
export function applySaved(queryClient: QueryClient, response: TaskResponse, reload = false): void {
  const full = response.full === true;
  replaceTask(queryClient, response.task, full);
  if (full && response.next) replaceTask(queryClient, response.next, true);
  if (!full && reload) void queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all() });
}

type ConflictHandler = { onConflict: (conflict: ScheduleConflict) => void };

/**
 * `AppModel.complete` (NexdoApp.swift:518-527): a toggle between COMPLETED and PLANNED.
 *
 * DIVERGENCE FROM THE BRIEF, FOLLOWING SWIFT: this is NOT optimistic. Swift awaits the server and
 * then calls `replaceTask` with the returned task; the circle button is disabled by `model.busy`
 * while the write is in flight rather than flipping ahead of the response. Completing a recurring
 * task creates the next occurrence server-side (`completeTask`, src/server/tasks.ts:89-97), and the
 * new row only exists in the answer, so an optimistic flip would show a list that is missing it.
 */
export function useCompleteTask({ onConflict }: ConflictHandler) {
  const queryClient = useQueryClient();
  return useMutation<NexdoTask, Error, NexdoTask>({
    mutationFn: async (task) => {
      const token = claim(task.id);
      const status = task.status === 'COMPLETED' ? 'PLANNED' : 'COMPLETED';
      const response = await scheduleRequest(
        (body) => endpoints.updateTask(task.id, body),
        { status },
        onConflict,
      );
      if (!isNewest(task.id, token)) {
        // A newer write to this task already landed; this older response must not overwrite it.
        throw new StaleWriteDiscarded();
      }
      // Completion can create the next occurrence of a recurring task, which a plain answer leaves out.
      applySaved(queryClient, response, Boolean(response.task.recurrence));
      return response.task;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agenda.all() });
    },
    onError: (error) => {
      if (isStaleWrite(error) || isConflictCancelled(error)) return;
    },
  });
}

/** A response that lost the race for its task. Never surfaced: the newer write is the correct state. */
export class StaleWriteDiscarded extends Error {
  constructor() {
    super('A newer change to this task already applied.');
    Object.setPrototypeOf(this, StaleWriteDiscarded.prototype);
    this.name = 'StaleWriteDiscarded';
  }
}

export function isStaleWrite(error: unknown): boolean {
  return error instanceof StaleWriteDiscarded;
}

/** `AppModel.saveTask` for the create path (NexdoApp.swift:495-506). */
export function useCreateTask({ onConflict }: ConflictHandler) {
  const queryClient = useQueryClient();
  return useMutation<NexdoTask, Error, TaskCreateInput>({
    mutationFn: async (input) => {
      const response = await scheduleRequest(
        (body) => endpoints.createTask(body as unknown as TaskCreateInput),
        input as unknown as Record<string, unknown>,
        onConflict,
      );
      applySaved(queryClient, response);
      return response.task;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agenda.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
    },
  });
}

/**
 * An edit from the details screen. `AppModel.saveTaskDetails` (NexdoApp.swift:558-586).
 *
 * The server refuses a body mixing `projectId` with a status or schedule change
 * (src/app/api/tasks/[id]/route.ts:26-28), so `TaskDraft` splits an edit into a details body and a
 * schedule body and this sends them in that order.
 */
export function useUpdateTask({ onConflict }: ConflictHandler) {
  const queryClient = useQueryClient();
  return useMutation<NexdoTask | null, Error, { id: string; details: Record<string, unknown>; schedule: Record<string, unknown> | null }>({
    mutationFn: async ({ id, details, schedule }) => {
      const token = claim(id);
      let latest: TaskResponse | null = null;
      if (Object.keys(details).length > 0) {
        const response = await scheduleRequest((body) => endpoints.updateTask(id, body), details, onConflict);
        latest = response;
      }
      if (schedule) {
        const response = await scheduleRequest((body) => endpoints.updateTask(id, body), schedule, onConflict);
        latest = response;
      }
      if (latest && !isNewest(id, token)) throw new StaleWriteDiscarded();
      // Swift refetches the canonical list after an edit: some deployments return a pre-update
      // snapshot for PATCH, including priority changes (NexdoApp.swift:568-571). A `full` answer was
      // read back after the change, so it is the canonical task.
      if (latest) applySaved(queryClient, latest, true);
      else void queryClient.invalidateQueries({ queryKey: queryKeys.tasks.all() });
      return latest?.task ?? null;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agenda.all() });
    },
  });
}

/**
 * `AppModel.saveClarifiedStep` (NexdoApp.swift:507-517): the "Save next step" button on the clarify
 * card. It sends the step as BOTH the title and the sole subtask, then refetches unless the answer
 * carries the new steps, because the server replaces every step row when `subtasks` is present.
 */
export function useSaveClarifiedStep({ onConflict }: ConflictHandler) {
  const queryClient = useQueryClient();
  return useMutation<NexdoTask, Error, { id: string; title: string }>({
    mutationFn: async ({ id, title }) => {
      const token = claim(id);
      const response = await scheduleRequest((body) => endpoints.updateTask(id, body), { title, subtasks: [title] }, onConflict);
      if (!isNewest(id, token)) throw new StaleWriteDiscarded();
      applySaved(queryClient, response, true);
      return response.task;
    },
  });
}

/**
 * `AppModel.changeTaskStatus` (NexdoApp.swift:588-600) for the detail screen's "Start task" button.
 * This is a plain status change, NOT a focus session: Swift wires that button to `changeTaskStatus`,
 * not to `startFocus` (TaskDetailsView.swift:123-125).
 */
export function useStartTask({ onConflict }: ConflictHandler) {
  const queryClient = useQueryClient();
  return useMutation<NexdoTask, Error, NexdoTask>({
    mutationFn: async (task) => {
      const token = claim(task.id);
      const response = await scheduleRequest(
        (body) => endpoints.updateTask(task.id, body),
        { status: 'IN_PROGRESS' },
        onConflict,
      );
      if (!isNewest(task.id, token)) throw new StaleWriteDiscarded();
      applySaved(queryClient, response);
      return response.task;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.agenda.all() });
    },
  });
}

/** Deletion is a CANCELLED status; the server soft-deletes and the filter drops it. */
export function useDeleteTask() {
  const queryClient = useQueryClient();
  return useMutation<string, Error, string>({
    mutationFn: async (id) => {
      claim(id);
      await endpoints.deleteTask(id);
      return id;
    },
    onSuccess: (id) => {
      // A history read before the deletion must not bring it back.
      noteWrite(id);
      bumpRevision();
      queryClient.setQueryData<TasksResponse>(queryKeys.tasks.all(), (previous) =>
        previous ? { ...previous, tasks: previous.tasks.filter((task) => task.id !== id) } : previous,
      );
      void queryClient.invalidateQueries({ queryKey: queryKeys.agenda.all() });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects.all() });
    },
  });
}
