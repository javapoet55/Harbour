import { afterEach, it, vi, expect } from 'vitest';
import { prisma } from './db';
import { pushTaskToExternal } from './calendar-sync';
import { deleteTask } from './tasks';
import { pushProvider } from '@/providers';
import { scheduleRequestedReminder, tickReminders } from './reminders';
import { POST } from '@/app/api/tasks/route';
import { requireUser } from '@/server/auth';
import { syncConnection } from './calendar-sync';
import { pushEventToExternal } from './calendar-sync';
const m = vi.hoisted(() => ({ upsert: vi.fn(), remove: vi.fn(), list: vi.fn() }));
vi.mock('@/providers/calendar', () => ({ calendarProviderFor: async () => ({ name: 'google', ...m }) }));
const users: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await prisma.user.deleteMany({ where: { id: { in: users.splice(0) } } });
});
async function setup() {
  const user = await prisma.user.create({
    data: {
      email: crypto.randomUUID() + '@nexdo.test',
      name: 'Test',
      passwordHash: 'unused',
      timeZone: 'UTC',
      preference: { create: { pushEnabled: true, emailEnabled: false, smsEnabled: false } },
    },
  });
  const userId = user.id;
  users.push(userId);
  await prisma.calendarConnection.create({
    data: {
      userId,
      provider: 'google',
      accountEmail: 'owner@nexdo.test',
      calendarId: 'primary',
      calendarName: 'Calendar',
      writeEnabled: true,
    },
  });
  const task = await prisma.task.create({
    data: { userId, title: 'Test task', startAt: new Date('2099-01-01T18:00:00Z'), status: 'PLANNED' },
  });
  m.upsert.mockReset();
  m.remove.mockReset();
  m.upsert.mockImplementation(async (w: { externalId?: string }) => ({ externalId: w.externalId ?? crypto.randomUUID() }));
  return { userId, id: task.id };
}
it('deletion before first sync never creates event', async () => {
  const { userId, id } = await setup();
  await deleteTask(userId, id);
  await pushTaskToExternal(userId, id);
  expect(m.upsert).toHaveBeenCalledTimes(0);
});
it('retry deletion does not recreate a synced event', async () => {
  const { userId, id } = await setup();
  await pushTaskToExternal(userId, id);
  await deleteTask(userId, id);
  await pushTaskToExternal(userId, id);
  expect(m.remove).toHaveBeenCalledTimes(1);
  await pushTaskToExternal(userId, id);
  expect(m.upsert).toHaveBeenCalledTimes(1);
});
it('overlapping first pushes avoid duplicates', async () => {
  const { userId, id } = await setup();
  m.upsert.mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 80));
    return { externalId: crypto.randomUUID() };
  });
  await Promise.all([pushTaskToExternal(userId, id), pushTaskToExternal(userId, id)]);
  expect(m.upsert).toHaveBeenCalledTimes(1);
});
it('overlap reminder ticks send once', async () => {
  const { userId, id } = await setup();
  const now = new Date();
  await prisma.reminder.create({
    data: {
      userId,
      taskId: id,
      fireAt: now,
      offsetLabel: 'at due time',
      idempotencyKey: crypto.randomUUID(),
      status: 'SCHEDULED',
    },
  });
  const send = vi.spyOn(pushProvider, 'send').mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 100));
    return { id: crypto.randomUUID(), status: 'SENT' as const };
  });
  await Promise.all([tickReminders(now, { userId }), tickReminders(now, { userId })]);
  expect(send).toHaveBeenCalledTimes(1);
});
vi.mock('@/server/auth', () => ({ requireUser: vi.fn() }));
vi.mock('@/server/replanner', () => ({ generateReplanProposal: vi.fn() }));
it('Quick Add creates a real recurring bill and requested reminder', async () => {
  const { userId } = await setup();
  vi.mocked(requireUser).mockResolvedValue(
    await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { preference: true } }),
  );
  const response = await POST(
    new Request('http://localhost/api/tasks', {
      method: 'POST',
      body: JSON.stringify({ title: 'Pay electricity bill on the 20th every month' }),
    }),
  );
  expect(response.status).toBe(200);
  const { task } = await response.json();
  const saved = await prisma.task.findUniqueOrThrow({ where: { id: task.id }, include: { recurrence: true, reminders: true } });
  expect(saved.recurrence?.frequency).toBe('MONTHLY');
  expect(saved.reminders).toHaveLength(1);
  expect(saved.reminders[0].fireAt).toEqual(saved.reminderAt);
});
it('moving a linked task externally updates task time', async () => {
  const { userId, id } = await setup();
  const connection = await prisma.calendarConnection.findFirstOrThrow({ where: { userId } });
  const startAt = new Date(Date.now() + 86400000);
  await prisma.task.update({ where: { id }, data: { startAt, dueAt: startAt, reminderAt: new Date(+startAt - 600000) } });
  await scheduleRequestedReminder(userId, id, new Date(+startAt - 600000));
  const w = await pushTaskToExternal(userId, id);
  if (!w || !('externalId' in w)) throw new Error('Missing provider id');
  const moved = new Date(+startAt + 3600000);
  m.list.mockResolvedValue({
    events: [{ externalId: w.externalId, title: 'Test task', startAt: moved, endAt: new Date(+moved + 1800000) }],
  });
  await syncConnection(userId, connection.id);
  expect((await prisma.calendarEvent.findFirstOrThrow({ where: { userId, externalId: w.externalId } })).startAt).toEqual(moved);
  expect(await prisma.task.findUniqueOrThrow({ where: { id } })).toMatchObject({
    startAt: moved,
    dueAt: moved,
    reminderAt: new Date(+moved - 600000),
  });
  await syncConnection(userId, connection.id);
  expect(await prisma.reminder.findFirstOrThrow({ where: { taskId: id } })).toMatchObject({
    generation: 1,
    fireAt: new Date(+moved - 600000),
  });
  m.list.mockResolvedValue({ events: [{ externalId: w.externalId, deleted: true }] });
  await syncConnection(userId, connection.id);
  expect(await prisma.task.findUniqueOrThrow({ where: { id } })).toMatchObject({
    startAt: null,
    status: 'INBOX',
    externalEventId: null,
    reminderAt: null,
  });
  expect((await prisma.reminder.findFirstOrThrow({ where: { taskId: id } })).status).toBe('CANCELLED');
});
for (const deleted of [false, true])
  it('external ' + (deleted ? 'deletion' : 'edit') + ' of NexDo-created event is reflected after sync', async () => {
    const { userId } = await setup();
    const connection = await prisma.calendarConnection.findFirstOrThrow({ where: { userId } });
    const startAt = new Date(Date.now() + 86400000),
      endAt = new Date(+startAt + 3600000);
    const event = await prisma.calendarEvent.create({ data: { userId, title: 'Demo', source: 'harbor', startAt, endAt } });
    await pushEventToExternal(userId, event.id);
    const record = await prisma.calendarEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(record.pushedExternalId).toBeTruthy();
    m.list.mockResolvedValue({ events: [{ externalId: record.pushedExternalId, title: 'Revised', startAt, endAt, deleted }] });
    await syncConnection(userId, connection.id);
    const refreshed = await prisma.calendarEvent.findUniqueOrThrow({ where: { id: event.id } });
    if (deleted) expect(refreshed.deletedAt).not.toBeNull();
    else expect(refreshed.title).toBe('Revised');
  });
it('serializes concurrent event creation and ignores stale listings after deletion', async () => {
  const { userId } = await setup();
  const connection = await prisma.calendarConnection.findFirstOrThrow({ where: { userId } });
  const startAt = new Date(Date.now() + 86400000),
    endAt = new Date(+startAt + 3600000);
  const event = await prisma.calendarEvent.create({ data: { userId, title: 'Demo', startAt, endAt } });
  m.upsert.mockImplementation(async () => {
    await new Promise((r) => setTimeout(r, 75));
    return { externalId: 'unique-event' };
  });
  await Promise.all([pushEventToExternal(userId, event.id), pushEventToExternal(userId, event.id)]);
  expect(m.upsert).toHaveBeenCalledTimes(1);
  await prisma.calendarEvent.update({ where: { id: event.id }, data: { deletedAt: new Date() } });
  await pushEventToExternal(userId, event.id);
  m.list.mockResolvedValue({ events: [{ externalId: 'unique-event', startAt, endAt, title: 'Stale copy' }] });
  await syncConnection(userId, connection.id);
  expect(await prisma.calendarEvent.count({ where: { userId, deletedAt: null } })).toBe(0);
});
it('never creates a replacement event after a PATCH reports a deletion', async () => {
  const { userId } = await setup();
  const startAt = new Date(Date.now() + 86400000),
    endAt = new Date(+startAt + 3600000);
  const event = await prisma.calendarEvent.create({ data: { userId, title: 'Demo', startAt, endAt } });
  await pushEventToExternal(userId, event.id);
  m.upsert.mockRejectedValueOnce(Object.assign(new Error('gone'), { status: 410 }));
  expect((await pushEventToExternal(userId, event.id)).status).toBe('failed');
  expect(m.upsert).toHaveBeenCalledTimes(2);
});
