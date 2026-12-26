import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from './db';
import { tickReminders } from './reminders';
import { pushProvider } from '@/providers';

const now = new Date(Math.floor(Date.now() / 1000) * 1000);
let userId = '';
beforeEach(async () => {
  userId = (await prisma.user.create({ data: { email: randomUUID() + '@example.test', name: 'Batch', passwordHash: 'x', preference: { create: { pushEnabled: true } } } })).id;
});
afterEach(async () => { vi.restoreAllMocks(); await prisma.user.delete({ where: { id: userId } }); });
const add = (label: string, minutesAgo: number, status = 'SCHEDULED') => prisma.reminder.create({ data: {
  userId, offsetLabel: label, status, fireAt: new Date(+now - minutesAgo * 60_000), idempotencyKey: randomUUID(), channelPlan: 'push',
} });

it('sends every due reminder once, oldest first, across small batches', async () => {
  // Several share one time, so a batch can end in the middle of them.
  for (let i = 0; i < 7; i++) await add('r' + i, 40 - Math.floor(i / 3) * 10);
  await add('later', -5);
  const send = vi.spyOn(pushProvider, 'send').mockResolvedValue({ id: 'ok', status: 'SENT' });
  expect(await tickReminders(now, { userId, batch: 2 })).toEqual({ processed: 7, scanned: 7 });
  expect(send).toHaveBeenCalledTimes(7);
  const attempts = await prisma.notificationAttempt.findMany({ where: { reminder: { userId } }, include: { reminder: true }, orderBy: { createdAt: 'asc' } });
  expect(new Set(attempts.map((a) => a.reminderId)).size).toBe(7);
  const order = attempts.map((a) => +a.reminder!.fireAt);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect((await tickReminders(now, { userId, batch: 2 })).processed).toBe(0);
});

it('moves past reminders that stay due instead of reading them for ever', async () => {
  vi.spyOn(pushProvider, 'send').mockResolvedValue({ id: '', status: 'FAILED', reason: 'temporary' });
  for (let i = 0; i < 5; i++) await add('waiting' + i, 10);
  expect(await tickReminders(now, { userId, batch: 2 })).toEqual({ processed: 5, scanned: 5 });
  // Each is waiting for its retry time: seen once, not sent again.
  expect(await tickReminders(now, { userId, batch: 2 })).toEqual({ processed: 0, scanned: 5 });
});
