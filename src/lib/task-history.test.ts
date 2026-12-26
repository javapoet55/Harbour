import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AgendaTask } from './types';
import { clearTaskHistory, loadTaskList } from './task-history';

type Row = AgendaTask & { updatedAt: string; deleted?: boolean };
const FINISHED = ['COMPLETED', 'CANCELLED'];
let rows: Row[], labels: string, asked: string[], broken: boolean;
const row = (id: string, status: string, minute: number, dueAt: string | null = null) => ({ id, title: id, status, dueAt, updatedAt: new Date(minute * 60_000).toISOString() }) as Row;
const finished = () => rows.filter((task) => !task.deleted && FINISHED.includes(task.status)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
const state = () => ({ total: finished().length, latest: finished()[0]?.updatedAt ?? null, labels });
// The same rules as `src/server/task-list.ts`, with pages of three.
const server = async (url: string) => {
  const params = new URL(url, 'http://localhost').searchParams;
  asked.push([params.get('scope'), params.has('since') && 'since', params.has('cursor') && 'more'].filter(Boolean).join(' '));
  if (params.get('scope') === 'active') return Response.json({ timeZone: 'UTC', tasks: rows.filter((task) => !task.deleted && !FINISHED.includes(task.status)), history: state() });
  if (broken) return Response.json({}, { status: 500 });
  let list = finished();
  if (params.get('since')) list = list.filter((task) => task.updatedAt >= params.get('since')!);
  const start = params.get('cursor') ? Number(params.get('cursor')) : 0;
  return Response.json({ tasks: list.slice(start, start + 3), nextCursor: list.length > start + 3 ? String(start + 3) : null, history: state() });
};
beforeEach(() => {
  clearTaskHistory(); labels = 'a'; asked = []; broken = false;
  rows = [row('open', 'PLANNED', 1), row('late', 'PLANNED', 1, '2026-01-02T00:00:00.000Z'), row('early', 'PLANNED', 1, '2026-01-01T00:00:00.000Z'), ...Array.from({ length: 7 }, (_, i) => row('done' + i, i ? 'COMPLETED' : 'CANCELLED', 10 + i))];
  vi.stubGlobal('fetch', vi.fn(server));
});
afterEach(() => vi.unstubAllGlobals());
const ids = (tasks: AgendaTask[]) => tasks.map((task) => task.id);
const all = () => rows.filter((task) => !task.deleted).map((task) => task.id).sort();

it('shows open tasks first, then every task in the order the server used to send', async () => {
  const onActive = vi.fn();
  const list = await loadTaskList({ onActive });
  expect(ids(onActive.mock.calls[0][0]).sort()).toEqual(['early', 'late', 'open']);
  expect(list).toMatchObject({ complete: true, timeZone: 'UTC' });
  expect(ids(list.tasks).sort()).toEqual(all());
  expect(list.tasks.map((task) => task.status)).toEqual(['CANCELLED', ...Array(6).fill('COMPLETED'), ...Array(3).fill('PLANNED')]);
  expect(ids(list.tasks).slice(-3)).toEqual(['early', 'late', 'open']);
  expect(asked).toEqual(['active', 'history', 'history more', 'history more']);
});

it('asks for nothing more when nothing changed, and keeps each task’s identity', async () => {
  const first = await loadTaskList(); asked = [];
  const onActive = vi.fn(), second = await loadTaskList({ onActive });
  expect(asked).toEqual(['active']);
  expect(onActive).not.toHaveBeenCalled();
  second.tasks.forEach((task, index) => expect(task).toBe(first.tasks[index]));
});

it('fetches only what changed after a task is completed or reopened', async () => {
  await loadTaskList();
  Object.assign(rows[0], { status: 'COMPLETED', updatedAt: row('', '', 99).updatedAt }); asked = [];
  let list = await loadTaskList();
  expect(asked).toEqual(['active', 'history since']);
  expect(ids(list.tasks).sort()).toEqual(all());
  expect(list.tasks.find((task) => task.id === 'open')!.status).toBe('COMPLETED');
  Object.assign(rows[0], { status: 'PLANNED', updatedAt: row('', '', 100).updatedAt }); asked = [];
  list = await loadTaskList();
  expect(asked).toEqual(['active', 'history since']);
  expect(list.tasks.filter((task) => task.id === 'open')).toMatchObject([{ status: 'PLANNED' }]);
});

it('starts again when a finished task was deleted or a folder renamed', async () => {
  await loadTaskList();
  rows[5].deleted = true; asked = [];
  expect(ids((await loadTaskList()).tasks).sort()).toEqual(all());
  expect(asked).toEqual(['active', 'history since', 'history', 'history more']);
  labels = 'b'; asked = [];
  await loadTaskList();
  expect(asked).toEqual(['active', 'history', 'history more']);
});

it('keeps open tasks when history fails, says so, and recovers', async () => {
  broken = true;
  const list = await loadTaskList();
  expect(list.complete).toBe(false);
  expect(ids(list.tasks).sort()).toEqual(['early', 'late', 'open']);
  broken = false;
  expect(await loadTaskList()).toMatchObject({ complete: true });
});

it('treats a plain answer as the whole list', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ tasks: [rows[0], rows[4]], timeZone: 'UTC' })));
  expect(await loadTaskList()).toMatchObject({ complete: true, tasks: [{ id: 'open' }, { id: 'done1' }] });
});
