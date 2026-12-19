import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import webpush from 'web-push';
import { prisma } from './db';
import { scheduleRequestedReminder, tickReminders } from './reminders';
import { runAssistantTurn } from './assistant';
import { emailProvider, pushProvider, smsProvider } from '@/providers';
import { MAX_CHANNEL_RETRIES, PUSH_NOT_REGISTERED, backoffMs, type Channel } from '@/lib/escalation';

/**
 * Reminder escalation against the REAL push provider (providers/index.ts:59), with VAPID configured
 * so it takes its web-push branch rather than the mock that returns SENT for everything. Only the
 * `web-push` transport itself is stubbed, which is the sole way to make a send fail the way the
 * network does. Email and SMS keep the mock branch the suite pins in vitest.config.ts.
 */
vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: vi.fn() } }));

const sendNotification = vi.mocked(webpush.sendNotification);
const at = (minutes: number) => new Date(Date.parse('2026-09-04T17:00:00.000Z') + minutes * 60_000);
let userId = '';
let reminderId = '';

const attempts = () => prisma.notificationAttempt.findMany({ where: { reminderId }, orderBy: { createdAt: 'asc' } });
const reminder = () => prisma.reminder.findUniqueOrThrow({ where: { id: reminderId } });
const channels = async () => (await attempts()).map((a) => `${a.channel}:${a.status}`);

async function subscribe() {
  await prisma.pushSubscription.create({ data: { userId, endpoint: `https://push.test/${randomUUID()}`, p256dh: 'key', auth: 'auth' } });
}

beforeEach(async () => {
  vi.clearAllMocks();
  // Configured, not mocked away: the provider does its real subscription lookup and error handling.
  vi.stubEnv('VAPID_PUBLIC_KEY', 'test-public-key');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'test-private-key');
  const user = await prisma.user.create({
    data: {
      email: `${randomUUID()}@escalation.test`,
      name: 'Escalation user',
      passwordHash: 'never-send-this-hash',
      timeZone: 'America/Los_Angeles',
      preference: { create: { pushEnabled: true, emailEnabled: true, smsEnabled: false, escalateToEmailMinutes: 15, escalateToSmsMinutes: 45 } },
    },
  });
  userId = user.id;
  const task = await prisma.task.create({ data: { userId, title: 'Critical call', status: 'PLANNED' } });
  const created = await prisma.reminder.create({
    data: { userId, taskId: task.id, fireAt: at(0), offsetLabel: 'at due time', idempotencyKey: `${task.id}:${randomUUID()}`, status: 'SCHEDULED' },
  });
  reminderId = created.id;
});

afterEach(async () => {
  if (userId) await prisma.user.deleteMany({ where: { id: userId } });
  vi.unstubAllEnvs();
  // `clearAllMocks` only clears calls, so a provider spy would otherwise outlive its test.
  vi.restoreAllMocks();
});

describe('individual reminders never send email', () => {
  beforeEach(() => { vi.spyOn(emailProvider, 'send').mockResolvedValue({ id: 'unexpected-email', status: 'SENT' }); });
  afterEach(() => { expect(emailProvider.send).not.toHaveBeenCalled(); });

  it('does not fall back to email when there is no push subscription', async () => {
    await tickReminders(at(0), { userId });
    expect(await channels()).toEqual(['push:FAILED']);
    expect((await attempts())[0].failureReason).toBe(PUSH_NOT_REGISTERED);
    expect((await reminder()).status).toBe('FAILED');
    await tickReminders(at(60), { userId });
    expect(await channels()).toHaveLength(1);
  });

  it('settles successful push without delayed email escalation', async () => {
    await subscribe();
    sendNotification.mockResolvedValue({ statusCode: 201, headers: {}, body: '' } as Awaited<ReturnType<typeof webpush.sendNotification>>);
    await tickReminders(at(0), { userId });
    expect((await reminder()).status).toBe('DELIVERED');
    await tickReminders(at(16), { userId });
    await tickReminders(at(60), { userId });
    expect(await channels()).toEqual(['push:SENT']);
    expect(await pushProvider.send({ userId, title: 't', body: 'b' })).toMatchObject({ status: 'SENT' });
  });

  it.each(['QUEUED', 'RETRYING'])('suppresses already queued legacy email fallback in %s', async status => {
    await prisma.reminder.update({ where: { id: reminderId }, data: { status, channelPlan: 'push,email' } });
    await prisma.notificationAttempt.create({ data: { reminderId, channel: 'push', status: 'FAILED', failureReason: PUSH_NOT_REGISTERED, createdAt: at(-10) } });
    await tickReminders(at(0), { userId });
    expect(await channels()).toEqual(['push:FAILED']);
    expect((await reminder()).status).toBe('FAILED');
  });

  it('does not email when push is disabled even if account and task email flags are enabled', async () => {
    await prisma.userPreference.update({ where: { userId }, data: { pushEnabled: false, emailEnabled: true } });
    await prisma.task.updateMany({ where: { userId }, data: { notifyPush: false, notifyEmail: true } });
    await tickReminders(at(0), { userId });
    expect(await channels()).toEqual([]);
    expect((await reminder()).status).toBe('FAILED');
  });

  it('keeps bounded push retries without falling back to email', async () => {
    await subscribe();
    sendNotification.mockRejectedValue(Object.assign(new Error('gateway'), { statusCode: 500 }));
    let clock = at(0);
    for (let failures = 0; failures < MAX_CHANNEL_RETRIES; failures++) {
      await tickReminders(clock, { userId });
      clock = new Date(+clock + backoffMs(failures + 1));
    }
    expect(await channels()).toEqual(Array(MAX_CHANNEL_RETRIES).fill('push:FAILED'));
    expect((await attempts()).map(row => row.retryCount)).toEqual([0, 1, 2, 3, 4]);
    expect((await reminder()).status).toBe('FAILED');
    expect((await tickReminders(at(60), { userId })).scanned).toBe(0);
  });

  it('preserves enabled critical SMS fallback', async () => {
    await prisma.userPreference.update({ where: { userId }, data: { smsEnabled: true, phoneNumber: '+15555550123' } });
    await prisma.reminder.update({ where: { id: reminderId }, data: { critical: true } });
    vi.spyOn(smsProvider, 'send').mockResolvedValue({ id: 'mock-sms', status: 'SENT' });
    await tickReminders(at(0), { userId });
    expect(await channels()).toEqual(['push:FAILED', 'sms:SENT']);
    expect((await reminder()).status).toBe('DELIVERED');
  });
});

describe('backfill of reminders that already reached the user', () => {
  const migration = path.resolve('prisma/sqlite/migrations/20260924000000_reminder_delivered_status/migration.sql');
  async function backfill() {
    const sql = readFileSync(migration, 'utf8').split(/\r?\n/).filter((line) => !line.startsWith('--')).join('\n');
    for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) await prisma.$executeRawUnsafe(statement);
  }
  async function stuck(status: string, sent: Array<[Channel, string, string?]>, key: string = randomUUID()) {
    const row = await prisma.reminder.create({ data: { userId, fireAt: at(0), offsetLabel: 'at due time', idempotencyKey: key, status } });
    for (const [channel, attemptStatus, failureReason] of sent) {
      await prisma.notificationAttempt.create({ data: { reminderId: row.id, channel, status: attemptStatus, failureReason, createdAt: at(1) } });
    }
    return row.id;
  }
  const statusOf = async (id: string) => (await prisma.reminder.findUniqueOrThrow({ where: { id } })).status;

  it('settles only reminders with no channel left, as the tick would', async () => {
    const bothSent = await stuck('QUEUED', [['push', 'SENT'], ['email', 'SENT']]);
    const pushDeadEmailSent = await stuck('QUEUED', [['push', 'FAILED', PUSH_NOT_REGISTERED], ['email', 'SENT']]);
    const opened = await stuck('QUEUED', [['push', 'SENT'], ['push', 'OPENED']]);
    const emailStillDue = await stuck('QUEUED', [['push', 'SENT']]);
    const neverReached = await stuck('RETRYING', [['push', 'FAILED', 'gateway 500']]);
    const testSent = await stuck('QUEUED', [['push', 'SENT']], `test:${userId}:1`);
    const testFailed = await stuck('QUEUED', [['sms', 'FAILED', 'Add a phone number in Settings first.']], `test:${userId}:2`);

    await backfill();

    expect(await statusOf(bothSent)).toBe('DELIVERED');
    expect(await statusOf(pushDeadEmailSent)).toBe('DELIVERED');
    expect(await statusOf(opened)).toBe('DELIVERED');
    expect(await statusOf(emailStillDue)).toBe('QUEUED');
    expect(await statusOf(neverReached)).toBe('RETRYING');
    expect(await statusOf(testSent)).toBe('DELIVERED');
    expect(await statusOf(testFailed)).toBe('FAILED');
  });
});

describe('a reminder moved to a new time starts a fresh occurrence', () => {
  const pushWorks = async () => {
    await subscribe();
    sendNotification.mockResolvedValue({ statusCode: 201, headers: {}, body: '' } as Awaited<ReturnType<typeof webpush.sendNotification>>);
  };
  /** The task's requested reminder, delivered by push at `at(0)`. */
  async function delivered() {
    await prisma.reminder.delete({ where: { id: reminderId } });
    const task = await prisma.task.findFirstOrThrow({ where: { userId } });
    reminderId = (await scheduleRequestedReminder(userId, task.id, at(0))).id;
    await tickReminders(at(0), { userId });
    await tickReminders(at(16), { userId });
    expect(await channels()).toEqual(['push:SENT']);
    expect((await reminder()).status).toBe('DELIVERED');
    return task.id;
  }

  it('sends again at the new time after the task is rescheduled, keeping the old attempts', async () => {
    await pushWorks();
    const taskId = await delivered();

    await scheduleRequestedReminder(userId, taskId, at(120));
    expect(await reminder()).toMatchObject({ status: 'SCHEDULED', generation: 1, fireAt: at(120) });

    // Not due yet, so nothing goes out early.
    await tickReminders(at(60), { userId });
    expect(await channels()).toEqual(['push:SENT']);

    // The new occurrence sends one push and settles without email.
    await tickReminders(at(120), { userId });
    expect((await reminder()).status).toBe('DELIVERED');
    await tickReminders(at(130), { userId });
    expect(await channels()).toEqual(['push:SENT', 'push:SENT']);
    await tickReminders(at(136), { userId });
    expect(await channels()).toEqual(['push:SENT', 'push:SENT']);
    expect((await attempts()).map((a) => a.generation)).toEqual([0, 1]);
    expect((await reminder()).status).toBe('DELIVERED');
    expect((await tickReminders(at(24 * 60), { userId })).scanned).toBe(0);
  });

  it('does not re-send when the task is saved again at the same time', async () => {
    await pushWorks();
    const taskId = await delivered();

    await scheduleRequestedReminder(userId, taskId, at(0), true);

    expect(await reminder()).toMatchObject({ status: 'DELIVERED', generation: 0, critical: true });
    await tickReminders(at(30), { userId });
    expect(await channels()).toEqual(['push:SENT']);
  });

  it('sends again two hours after a snooze', async () => {
    await pushWorks();
    await delivered();

    await runAssistantTurn(userId, 'snooze that reminder');

    const snoozed = await reminder();
    expect(snoozed).toMatchObject({ status: 'SCHEDULED', generation: 1 });
    expect(Math.abs(snoozed.fireAt.getTime() - (Date.now() + 2 * 60 * 60_000))).toBeLessThan(60_000);
    await tickReminders(snoozed.fireAt, { userId });
    expect(await channels()).toEqual(['push:SENT', 'push:SENT']);
  });

  it('bounds retries and escalation per occurrence', async () => {
    vi.spyOn(emailProvider, 'send').mockResolvedValue({ id: '', status: 'FAILED', reason: 'SendGrid 500' });
    const exhaust = async (from: Date) => {
      let clock = from;
      await tickReminders(clock, { userId });
      for (let failures = 1; failures <= MAX_CHANNEL_RETRIES; failures += 1) {
        clock = new Date(clock.getTime() + backoffMs(failures));
        await tickReminders(clock, { userId });
      }
      return clock;
    };
    const task = await prisma.task.findFirstOrThrow({ where: { userId } });
    await prisma.reminder.delete({ where: { id: reminderId } });
    reminderId = (await scheduleRequestedReminder(userId, task.id, at(0))).id;

    // First occurrence: permanently failed push settles without email.
    let clock = await exhaust(at(0));
    expect((await reminder()).status).toBe('FAILED');
    const firstRows = (await attempts()).length;
    expect(firstRows).toBe(1);

    // The new occurrence gets its own, equally bounded, set of attempts.
    await scheduleRequestedReminder(userId, task.id, at(24 * 60));
    clock = await exhaust(at(24 * 60));
    expect((await reminder()).status).toBe('FAILED');
    const rows = await attempts();
    expect(rows).toHaveLength(2 * firstRows);
    expect(rows.filter((a) => a.generation === 1).map((a) => a.retryCount)).toEqual([0]);

    const later = await tickReminders(new Date(clock.getTime() + 24 * 60 * 60_000), { userId });
    expect(later.scanned).toBe(0);
    expect(await attempts()).toHaveLength(2 * firstRows);
  });
});

describe('exclusive reminder dispatch', () => {
  async function scan() {
    return prisma.reminder.findMany({
      where: { id: reminderId },
      include: { attempts: true, user: { include: { preference: true } }, task: true },
    });
  }

  it('lets only one worker send on concurrent ticks, including on a permitted retry', async () => {
    const send = vi.spyOn(pushProvider, 'send')
      .mockResolvedValueOnce({ id: '', status: 'FAILED', reason: 'temporary' })
      .mockResolvedValue({ id: 'ok', status: 'SENT' });
    for (const now of [at(0), new Date(+at(0) + backoffMs(1))]) {
      const workers = await Promise.all([tickReminders(now, { userId }), tickReminders(now, { userId })]);
      expect(workers.map(w => w.processed).sort()).toEqual([0, 1]);
    }
    expect(send).toHaveBeenCalledTimes(2);
    expect(await channels()).toEqual(['push:FAILED', 'push:SENT']);
  });

  it('rejects a competing fallback from a stale scan while push is in flight', async () => {
    await prisma.reminder.update({ where: { id: reminderId }, data: { critical: true } });
    const stale = await scan();
    Object.assign(stale[0].user.preference!, { pushEnabled: false, smsEnabled: true, phoneNumber: '+12025550123' });
    const sms = vi.spyOn(smsProvider, 'send').mockResolvedValue({ id: 'unexpected', status: 'SENT' });
    const push = vi.spyOn(pushProvider, 'send').mockImplementationOnce(async () => {
      // Prisma resolves delegate methods dynamically, so restore the actual function.
      const original = prisma.reminder.findMany;
      prisma.reminder.findMany = vi.fn().mockResolvedValue(stale) as unknown as typeof original;
      try {
        await tickReminders(at(0), { userId });
      } finally {
        prisma.reminder.findMany = original;
      }
      return { id: 'ok', status: 'SENT' };
    });
    await tickReminders(at(0), { userId });
    expect(push).toHaveBeenCalledTimes(1);
    expect(sms).not.toHaveBeenCalled();
    expect(await channels()).toEqual(['push:SENT']);
  });

  it('never retries an expired claim or accepts a late failure as permission to retry', async () => {
    const send = vi.spyOn(pushProvider, 'send').mockImplementationOnce(async () => {
      await tickReminders(at(6), { userId });
      return { id: '', status: 'FAILED', reason: 'timeout' };
    });
    await tickReminders(at(0), { userId });
    await tickReminders(at(10), { userId });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await channels()).toEqual(['push:UNKNOWN']);
    expect((await reminder()).status).toBe('FAILED');
  });
});
