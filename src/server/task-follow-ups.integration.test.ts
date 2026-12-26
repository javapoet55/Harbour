import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';

const m = vi.hoisted(() => ({ push: vi.fn(), replan: vi.fn(), after: vi.fn(), user: { id: '', timeZone: 'UTC' } }));
vi.mock('next/server', async (original) => ({ ...await original<typeof import('next/server')>(), after: m.after }));
vi.mock('@/server/auth', () => ({ requireUser: vi.fn(async () => m.user) }));
vi.mock('./calendar-sync', () => ({ pushTaskToExternal: m.push }));
vi.mock('./replanner', () => ({ generateReplanProposal: m.replan }));
import { prisma } from './db';
import { followUpTaskChange, runDueTaskFollowUps, runTaskFollowUp } from './task-follow-ups';
import { PATCH } from '@/app/api/tasks/[id]/route';

let deferred: Array<() => Promise<void>> = [];
const rows = () => prisma.taskFollowUp.findMany({ where: { userId: m.user.id }, orderBy: { key: 'asc' } });
beforeEach(async () => {
  for (const mock of [m.push, m.replan, m.after]) mock.mockReset(); deferred = [];
  m.after.mockImplementation((run: () => Promise<void>) => { deferred.push(run); });
  m.user.id = (await prisma.user.create({ data: { email: `${randomUUID()}@follow-up.test`, name: 'Follow up', passwordHash: '', timeZone: 'UTC' } })).id;
});
afterEach(async () => { vi.unstubAllEnvs(); await prisma.user.delete({ where: { id: m.user.id } }); });
const newTask = () => prisma.task.create({ data: { userId: m.user.id, title: 'Write report', status: 'PLANNED', startAt: new Date(Date.now() + 86_400_000), durationMin: 30 } });
const patch = (id: string, body: object) => PATCH(new Request('http://localhost/api/tasks/x', { method: 'PATCH', body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });

it('answers before the calendar write, then writes the calendar and replans in that order', async () => {
  const task = await newTask();
  const response = await patch(task.id, { status: 'COMPLETED' });
  expect(response.status).toBe(200);
  expect((await response.json()).task).toMatchObject({ id: task.id, status: 'COMPLETED' });
  expect(m.push).not.toHaveBeenCalled();
  expect((await rows()).map((row) => row.key)).toEqual([`push:${task.id}`, `replan:${m.user.id}`]);
  await deferred[0]();
  expect(m.push).toHaveBeenCalledWith(m.user.id, task.id);
  expect(m.push.mock.invocationCallOrder[0]).toBeLessThan(m.replan.mock.invocationCallOrder[0]);
  expect(await rows()).toEqual([]);
});

it('keeps the saved change and retries later when the calendar provider fails', async () => {
  const task = await newTask();
  m.push.mockRejectedValueOnce(new Error('provider down'));
  expect((await patch(task.id, { title: 'Renamed' })).status).toBe(200);
  await deferred[0]();
  expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).title).toBe('Renamed');
  expect(m.replan).toHaveBeenCalledTimes(1);
  const [row] = await rows();
  expect(row).toMatchObject({ key: `push:${task.id}`, attempts: 1, leaseUntil: null });
  expect(+row.runAfter).toBeGreaterThan(Date.now());
  expect(await runTaskFollowUp(row.key)).toBe('busy'); // Not due yet.
  await prisma.taskFollowUp.update({ where: { key: row.key }, data: { runAfter: new Date(0) } });
  await runDueTaskFollowUps({ userIds: [m.user.id] });
  expect(m.push).toHaveBeenCalledTimes(2);
  expect(await rows()).toEqual([]);
});

it('drops what retrying cannot fix, and gives up after the last attempt', async () => {
  m.push.mockRejectedValue(new Error('CALENDAR_WRITE_DISABLED'));
  await followUpTaskChange(m.user.id, { push: ['a'], replan: false });
  await deferred[0]();
  expect(await rows()).toEqual([]);
  m.push.mockRejectedValue(new Error('provider down'));
  await prisma.taskFollowUp.create({ data: { key: 'push:b', userId: m.user.id, runAfter: new Date(0), attempts: 7 } });
  expect(await runTaskFollowUp('push:b')).toBe('failed');
  expect(await rows()).toEqual([]);
});

it('runs again when the task changes while its calendar write is running', async () => {
  await followUpTaskChange(m.user.id, { push: ['c'], replan: false });
  m.push.mockImplementationOnce(async () => { await followUpTaskChange(m.user.id, { push: ['c'], replan: false }); });
  await deferred[0]();
  expect(m.push).toHaveBeenCalledTimes(2);
  expect(await rows()).toEqual([]);
});

it('lets one process run a follow-up, and another take over after a crash', async () => {
  const key = 'push:d';
  await prisma.taskFollowUp.create({ data: { key, userId: m.user.id, runAfter: new Date(0) } });
  const both = await Promise.all([runTaskFollowUp(key), runTaskFollowUp(key)]);
  expect(both).toContain('done');
  expect(m.push).toHaveBeenCalledTimes(1);
  await prisma.taskFollowUp.create({ data: { key, userId: m.user.id, runAfter: new Date(0), leaseUntil: new Date(Date.now() + 60_000) } });
  expect(await runTaskFollowUp(key)).toBe('busy');
  await prisma.taskFollowUp.update({ where: { key }, data: { leaseUntil: new Date(Date.now() - 1) } });
  expect(await runTaskFollowUp(key)).toBe('done');
});

it('finishes the follow-ups before returning when there is no request to defer to', async () => {
  m.after.mockImplementation(() => { throw new Error('outside a request scope'); });
  await followUpTaskChange(m.user.id, { push: ['e'] });
  expect(m.push).toHaveBeenCalledTimes(1);
  expect(m.replan).toHaveBeenCalledTimes(1);
});
