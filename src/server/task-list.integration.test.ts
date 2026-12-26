import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from './db';

const userId = 'list-' + randomUUID(), otherId = 'list-other-' + randomUUID();
vi.mock('@/server/auth', () => ({ requireUser: vi.fn(async () => ({ id: userId, timeZone: 'UTC' })) }));
vi.mock('./calendar-sync', () => ({ pushTaskToExternal: vi.fn() }));
import { GET, POST } from '@/app/api/tasks/route';
import { PATCH } from '@/app/api/tasks/[id]/route';
import { scheduleContextVersion } from './replanner';

const get = async (query = '') => { const response = await GET(new Request('http://localhost/api/tasks' + query)); return { status: response.status, body: await response.json() }; };
const patch = async (id: string, body: object) => (await PATCH(new Request('http://localhost', { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) })).json();
const ids = (tasks: Array<{ id: string }>) => tasks.map((task) => task.id).sort();

beforeAll(async () => {
  for (const id of [userId, otherId]) await prisma.user.create({ data: { id, email: id + '@example.test', name: 'List', timeZone: 'UTC', passwordHash: 'x' } });
  await prisma.task.create({ data: { userId: otherId, title: 'Not mine', status: 'COMPLETED' } });
  await prisma.task.create({ data: { userId, title: 'Open', status: 'PLANNED' } });
  await prisma.task.create({ data: { userId, title: 'Waiting', status: 'WAITING' } });
  await prisma.task.create({ data: { userId, title: 'Deleted', status: 'CANCELLED', deletedAt: new Date() } });
  // Several share one timestamp, so a page can end in the middle of them.
  for (let i = 0; i < 7; i++) await prisma.task.create({ data: { userId, title: 'Done ' + i, status: 'COMPLETED', updatedAt: new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 4))) } });
});
afterAll(() => prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } }));

it('sends active tasks first and pages the rest into exactly the full list', async () => {
  const everything = (await get()).body;
  expect(everything.tasks).toHaveLength(9);
  expect(everything.history).toBeUndefined();
  const active = (await get('?scope=active')).body;
  expect(active.tasks.map((task: { title: string }) => task.title).sort()).toEqual(['Open', 'Waiting']);
  expect(active.history).toMatchObject({ total: 7, latest: '2026-01-02T00:00:00.000Z' });
  const history: Array<{ id: string }> = [];
  let cursor: string | null = null, pages = 0;
  do {
    const page: { tasks: Array<{ id: string }>; nextCursor: string | null } = (await get('?scope=history&limit=2' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''))).body;
    history.push(...page.tasks); cursor = page.nextCursor; pages += 1;
  } while (cursor);
  expect(pages).toBe(4);
  expect(ids([...active.tasks, ...history])).toEqual(ids(everything.tasks));
  expect(history.map((task) => ({ ...task }))).toEqual(expect.arrayContaining([expect.objectContaining({ subtasks: [], tags: [], project: null })]));
});

it('returns only what changed since the last look, and says when a folder was renamed', async () => {
  const before = (await get('?scope=active')).body;
  await patch(before.tasks[0].id, { status: 'COMPLETED' });
  const after = (await get('?scope=active')).body;
  expect(after.history.total).toBe(before.history.total + 1);
  expect(after.history.labels).toBe(before.history.labels);
  const changed = (await get('?scope=history&since=' + encodeURIComponent(new Date(+new Date(before.history.latest) + 1).toISOString()))).body;
  expect(ids(changed.tasks)).toEqual([before.tasks[0].id]);
  const project = await prisma.project.create({ data: { userId, name: 'Home' } });
  const named = (await get('?scope=active')).body.history.labels;
  expect(named).not.toBe(after.history.labels);
  await prisma.project.update({ where: { id: project.id }, data: { name: 'House' } });
  expect((await get('?scope=active')).body.history.labels).not.toBe(named);
});

it('refuses a malformed page', async () => {
  for (const query of ['limit=0', 'limit=501', 'limit=x', 'since=yesterday', 'cursor=nope', 'cursor=2026-13-45T00:00:00.000Z_a'])
    expect((await get('?scope=history&' + query)).status).toBe(400);
});

it('answers a save with the task as the list shows it, and the next occurrence of a repeating one', async () => {
  const created = await (await POST(new Request('http://localhost', { method: 'POST', body: JSON.stringify({ title: 'Water plants', startAt: new Date(Date.now() + 86_400_000).toISOString(), recurrence: { frequency: 'DAILY' }, allowScheduleConflict: true }) }))).json();
  const listed = async (id: string) => (await get()).body.tasks.find((task: { id: string }) => task.id === id);
  expect(created.full).toBe(true);
  expect(created.task).toEqual(await listed(created.task.id));
  const edited = await patch(created.task.id, { title: 'Water all plants', subtasks: ['Fill can'], recurrence: { frequency: 'WEEKLY' } });
  expect(edited.task).toEqual(await listed(created.task.id));
  expect(edited.task).toMatchObject({ title: 'Water all plants', recurrence: { frequency: 'WEEKLY' }, subtasks: [{ title: 'Fill can' }] });
  const done = await patch(created.task.id, { status: 'COMPLETED', allowScheduleConflict: true });
  expect(done.task).toEqual(await listed(created.task.id));
  expect(done.next).toEqual(await listed(done.next.id));
  expect(done.next).toMatchObject({ title: 'Water all plants', status: 'PLANNED' });
  expect(JSON.stringify(done)).not.toContain('passwordHash');
});

it('notices every change that can make a plan stale, and nothing else', async () => {
  const task = await prisma.task.create({ data: { userId, title: 'Plan me' } }), other = await prisma.task.create({ data: { userId, title: 'And me' } });
  const event = await prisma.calendarEvent.create({ data: { userId, title: 'Meet', startAt: new Date(0), endAt: new Date(1) } });
  let version = await scheduleContextVersion(userId);
  const same = async () => expect(await scheduleContextVersion(userId)).toBe(version);
  const moved = async () => { const next = await scheduleContextVersion(userId); expect(next).not.toBe(version); version = next; };
  await same();
  // A calendar sync that saves the same values again must not reject an approved plan.
  await prisma.calendarEvent.update({ where: { id: event.id }, data: { title: 'Meet', updatedAt: new Date(5) } }); await same();
  await prisma.calendarEvent.create({ data: { userId: otherId, title: 'Theirs', startAt: new Date(0), endAt: new Date(1) } }); await same();
  await prisma.userMemory.create({ data: { userId, key: 'runtime:x', kind: 'runtime', value: '1' } }); await same();
  await prisma.calendarEvent.update({ where: { id: event.id }, data: { endAt: new Date(2) } }); await moved();
  await prisma.calendarEvent.update({ where: { id: event.id }, data: { deletedAt: new Date(3) } }); await moved();
  await prisma.task.update({ where: { id: task.id }, data: { title: 'Changed', updatedAt: new Date(9) } }); await moved();
  const link = await prisma.taskDependency.create({ data: { taskId: task.id, dependsOnId: other.id } }); await moved();
  await prisma.taskDependency.delete({ where: { id: link.id } }); await moved();
  await prisma.userMemory.create({ data: { userId, key: 'preference:x', kind: 'preference', value: '1' } }); await moved();
  await prisma.userPreference.create({ data: { userId } }); await moved();
  await prisma.calendarConnection.create({ data: { userId, provider: 'google', accountEmail: 'a', calendarId: 'c', calendarName: 'C' } }); await moved();
  await prisma.user.update({ where: { id: userId }, data: { timeZone: 'Asia/Kolkata' } }); await moved();
  await prisma.task.delete({ where: { id: other.id } }); await moved();
});

it('still answers with the whole saved task when reading it back fails', async () => {
  const task = await prisma.task.create({ data: { userId, title: 'Saved anyway', durationMin: 20 } });
  const original = prisma.task.findFirst.bind(prisma.task);
  // Only the read-back asks for the list's tags.
  const read = vi.spyOn(prisma.task, 'findFirst').mockImplementation(((args: { include?: { tags?: unknown } }) => (args?.include?.tags ? Promise.reject(new Error('offline')) : original(args as never))) as never);
  try {
    const answer = await patch(task.id, { status: 'COMPLETED', allowScheduleConflict: true });
    expect(answer.full).toBeUndefined();
    expect(answer.task).toMatchObject({ id: task.id, title: 'Saved anyway', status: 'COMPLETED', durationMin: 20 });
  } finally { read.mockRestore(); }
});
