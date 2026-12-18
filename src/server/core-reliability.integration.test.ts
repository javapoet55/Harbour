import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { pushProvider } from '@/providers';
import { pushEventToExternal, pushTaskToExternal, syncConnection } from './calendar-sync';
import { scheduleRequestedReminder, tickReminders } from './reminders';

const provider = vi.hoisted(() => ({ list: vi.fn(), upsert: vi.fn(), remove: vi.fn() }));
vi.mock('@/providers/calendar', () => ({ calendarProviderFor: async () => provider }));
let userId: string;
let connectionId: string;
const startAt = new Date(Date.now() + 86400000);
const endAt = new Date(+startAt + 1800000);
const slot = { startAt, endAt, title: 'Planning' };
const remote = { ...slot, externalId: 'remote' };
const task = () => prisma.task.create({ data: { userId, title: slot.title, startAt, dueAt: startAt, status: 'PLANNED' } });
const local = () => prisma.calendarEvent.create({ data: { userId, ...slot } });
const sync = async (events: object[]) => {
  provider.list.mockResolvedValueOnce({ events, syncToken: 'latest' });
  await syncConnection(userId, connectionId);
};
beforeEach(async () => {
  vi.resetAllMocks();
  provider.upsert.mockResolvedValue({ externalId: 'remote' });
  userId = (await prisma.user.create({ data: { email: crypto.randomUUID() + '@example.test', passwordHash: 'unused', name: 'Test', preference: { create: {} } } })).id;
  connectionId = (await prisma.calendarConnection.create({ data: { userId, provider: 'google', accountEmail: 'test@example.test', calendarName: 'Test', calendarId: 'primary', writeEnabled: true } })).id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.user.delete({ where: { id: userId } });
});

it('never posts a cancelled or deleted task without a provider link', async () => {
  const { id } = await task();
  for (const data of [{ status: 'CANCELLED' }, { status: 'PLANNED', deletedAt: new Date() }]) {
    await prisma.task.update({ where: { id }, data });
    expect(await pushTaskToExternal(userId, id)).toBeNull();
  }
  expect(provider.upsert).not.toHaveBeenCalled();
});

it('compensates when a task is deleted during the remote create', async () => {
  const { id } = await task();
  provider.upsert.mockImplementationOnce(async () => {
    await prisma.task.update({ where: { id }, data: { deletedAt: new Date() } });
    return { externalId: 'remote' };
  });
  await pushTaskToExternal(userId, id);
  expect(provider.remove).toHaveBeenCalledWith('remote');
  await sync([remote]);
  expect(await prisma.calendarEvent.count({ where: { userId, deletedAt: null } })).toBe(0);
});

it.each(['event','task'])('excludes concurrent %s creates while a provider call is pending', async kind => {
  const { id } = await (kind === 'event' ? local() : task());
  const push = () => kind === 'event' ? pushEventToExternal(userId, id) : pushTaskToExternal(userId, id);
  provider.upsert.mockImplementationOnce(async () => {
    await Promise.allSettled([push()]);
    return { externalId: 'remote' };
  });
  await push();
  expect(provider.upsert).toHaveBeenCalledTimes(1);
  expect(provider.upsert.mock.calls[0][0].createKey).toMatch(/^[a-f0-9]{64}$/);
  expect(await prisma.calendarWriteLease.count({ where: { key: kind + ':' + id } })).toBe(0);
});

it('updates the pushed original then protects its deletion against stale pages', async () => {
  const { id } = await local();
  await pushEventToExternal(userId, id);
  await sync([{ ...remote, title: 'Changed', location: 'Room A' }]);
  expect(await prisma.calendarEvent.findMany({ where: { userId } })).toMatchObject([{ id, title: 'Changed', location: 'Room A' }]);
  await prisma.calendarEvent.update({ where: { id }, data: { deletedAt: new Date() } });
  await pushEventToExternal(userId, id);
  await sync([remote]);
  expect(await prisma.calendarEvent.count({ where: { userId, deletedAt: null } })).toBe(0);
});

it('retires missing originals on full snapshots and never recreates a provider 404', async () => {
  const { id } = await local();
  await pushEventToExternal(userId, id);
  provider.upsert.mockRejectedValueOnce({ status: 404 });
  await pushEventToExternal(userId, id);
  expect(provider.upsert).toHaveBeenCalledTimes(2);
  expect((await prisma.calendarEvent.findUniqueOrThrow({ where: { id } })).deletedAt).toBeTruthy();
  provider.upsert.mockResolvedValueOnce({ externalId: 'second' });
  await pushEventToExternal(userId, (await local()).id);
  await sync([]);
  expect(await prisma.calendarEvent.count({ where: { userId, deletedAt: null } })).toBe(0);
});

it('moves a linked task and reminder exactly once then detaches on remote cancellation', async () => {
  const { id } = await task();
  await pushTaskToExternal(userId, id);
  const fireAt = new Date(+startAt - 600000);
  const reminder = await scheduleRequestedReminder(userId, id, fireAt);
  const moved = { ...remote, title: 'Moved', startAt: endAt, endAt: new Date(+endAt + 3600000) };
  await sync([moved]);
  await sync([moved]);
  const read = () => prisma.task.findUniqueOrThrow({ where: { id }, include: { reminders: true } });
  expect(await read()).toMatchObject({ title: 'Moved', startAt: endAt, dueAt: endAt, durationMin: 60,
    reminders: [{ id: reminder.id, generation: 1, fireAt: new Date(+endAt - 600000) }] });
  await sync([{ externalId: 'remote', deleted: true }]);
  await sync([remote]);
  expect(await read()).toMatchObject({ startAt: null, calendarEventId: null, externalEventId: null, reminders: [{ status: 'CANCELLED' }] });
  expect(await prisma.calendarEvent.count({ where: { userId, deletedAt: null } })).toBe(0);
});

it('reserves delivery before sending and allows a new generation', async () => {
  const { id } = await task();
  const now = new Date();
  await scheduleRequestedReminder(userId, id, now);
  const send = vi.spyOn(pushProvider, 'send').mockResolvedValue({ id: 'ok', status: 'SENT' });
  send.mockImplementationOnce(async () => {
    await tickReminders(now, { userId });
    return { id: 'ok', status: 'SENT' };
  });
  await tickReminders(now, { userId });
  expect(send).toHaveBeenCalledTimes(1);
  const later = new Date(+now + 60000);
  await scheduleRequestedReminder(userId, id, later);
  await tickReminders(later, { userId });
  expect(send).toHaveBeenCalledTimes(2);
});

it('does not replay an ambiguous transport failure after restart', async () => {
  const { id } = await task();
  const now = new Date();
  const r = await scheduleRequestedReminder(userId, id, now);
  const send = vi.spyOn(pushProvider, 'send').mockRejectedValue(new Error('lost response'));
  await tickReminders(now, { userId });
  await tickReminders(new Date(+now + 60000), { userId });
  await tickReminders(new Date(+now + 3 * 3600000), { userId });
  expect(send).toHaveBeenCalledTimes(1);
  expect(await prisma.reminder.findUnique({ where: { id: r.id } })).toMatchObject({ status: 'EXPIRED' });
});
