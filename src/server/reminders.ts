import { createHash } from 'node:crypto';
import { measuredJob, recordEvent } from '@/server/health/telemetry';
import { prisma } from './db';
import type { Prisma } from '@/generated/prisma';
import { anyDelivered, escalationExhausted, isPermanentFailure, nextEscalationChannel, SMS_NO_PHONE_NUMBER, type Attempt, type Channel, type EscalationPrefs } from '@/lib/escalation';
import { pushProvider, smsProvider } from '@/providers';
import { inc } from '@/lib/metrics';
import { log } from '@/lib/logger';

export async function scheduleDefaultReminders(userId: string, taskId: string, dueAt: Date, critical = false, db: ReminderDb = prisma) {
  const offsets = critical
    ? [
        { ms: 24 * 60 * 60 * 1000, label: '1 day before' },
        { ms: 60 * 60 * 1000, label: '1 hour before' },
        { ms: 10 * 60 * 1000, label: '10 minutes before' },
        { ms: 0, label: 'at due time' },
      ]
    : [
        { ms: 30 * 60 * 1000, label: '30 minutes before' },
        { ms: 0, label: 'at due time' },
      ];

  for (const offset of offsets) {
    const fireAt = new Date(dueAt.getTime() - offset.ms);
    const key = `${taskId}:${offset.label}`;
    await upsertReminderOccurrence(db, {
      userId,
      taskId,
      fireAt,
      offsetLabel: offset.label,
      critical,
      idempotencyKey: key,
      channelPlan: critical ? 'push,sms' : 'push',
    }, { critical, channelPlan: critical ? 'push,sms' : 'push' });
  }
}

export async function scheduleRequestedReminder(userId: string, taskId: string, fireAt: Date, critical = false, db: ReminderDb = prisma) {
  const idempotencyKey = `${taskId}:requested`;
  return upsertReminderOccurrence(
    db,
    { userId, taskId, fireAt, offsetLabel: 'requested reminder', critical, idempotencyKey, channelPlan: critical ? 'push,sms' : 'push' },
    { critical, channelPlan: critical ? 'push,sms' : 'push' },
  );
}

// Reconcile the same two modes used on creation. Keep delivery history, invalidate stale jobs
// and never create default notifications for a call-only reminder.
export async function reconcileTaskAlerts(db: ReminderDb, task: Pick<Prisma.TaskGetPayload<object>,
  'id' | 'userId' | 'startAt' | 'dueAt' | 'reminderAt' | 'critical' | 'notifyPush' | 'status'>) {
  const { id, userId, startAt, dueAt, reminderAt, critical } = task;
  if (['COMPLETED', 'CANCELLED'].includes(task.status)) return cancelTaskReminders(db, userId, id);
  const labels = reminderAt ? (task.notifyPush ? ['requested reminder'] : [])
    : critical ? ['1 day before', '1 hour before', '10 minutes before', 'at due time'] : ['30 minutes before', 'at due time'];
  await db.reminder.updateMany({
    where: { userId, taskId: id, status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] },
      offsetLabel: { in: ['requested reminder', '1 day before', '1 hour before', '10 minutes before', '30 minutes before', 'at due time'], notIn: labels } },
    data: { status: 'CANCELLED', generation: { increment: 1 } },
  });
  if (reminderAt) {
    if (labels.length) await scheduleRequestedReminder(userId, id, reminderAt, critical, db);
  } else if (startAt) await scheduleDefaultReminders(userId, id, dueAt ?? startAt, critical, db);
  // Only re-arm a cancelled future occurrence, never an already delivered alert.
  await db.reminder.updateMany({
    where: { userId, taskId: id, status: 'CANCELLED', offsetLabel: { in: labels }, fireAt: { gt: new Date() } },
    data: { status: 'SCHEDULED', generation: { increment: 1 } },
  });
}

type ReminderDb = Pick<Prisma.TransactionClient, 'reminder'>;

/**
 * Opens a reminder's next occurrence. Moving it to a different time bumps its generation, so the attempts
 * made for the old time (kept as history) no longer count for escalation, retries or DELIVERED, and it
 * fires again. Saving the same time again leaves it exactly as it is, so editing a task's details does
 * not re-send a reminder that already went out.
 */
export async function upsertReminderOccurrence(db: ReminderDb, create: Prisma.ReminderUncheckedCreateInput, update: Prisma.ReminderUncheckedUpdateInput = {}) {
  const { idempotencyKey, fireAt } = create;
  await db.reminder.updateMany({ where: { idempotencyKey, NOT: { fireAt } }, data: { ...update, fireAt, status: 'SCHEDULED', generation: { increment: 1 } } });
  return db.reminder.upsert({ where: { idempotencyKey }, update, create });
}

/** Moves an existing reminder to `fireAt` as a new occurrence, as a snooze does. */
export function reopenReminder(db: ReminderDb, id: string, fireAt: Date) {
  return db.reminder.update({ where: { id }, data: { fireAt, status: 'SCHEDULED', generation: { increment: 1 } } });
}

/**
 * Sends every due reminder. `scope.userId` limits the tick to one account: tests share one database across
 * parallel workers, and an unscoped tick there sends (and changes) other test files' reminders.
 */
/** A reminder nothing has tried to send for this long is left unsent rather than delivered hours late. */
export const STALE_REMINDER_MS = 2 * 60 * 60_000;

async function tickRemindersImpl(now = new Date(), scope: { userId?: string } = {}) {
  // When the scheduler (re)starts after a gap, old untouched reminders would otherwise all go out at once.
  await prisma.reminder.updateMany({ where: {
    ...(scope.userId ? { userId: scope.userId } : {}),
    fireAt: { lt: new Date(now.getTime() - STALE_REMINDER_MS) }, status: 'SCHEDULED', attempts: { none: {} },
  }, data: { status: 'EXPIRED' } });
  const due = await prisma.reminder.findMany({
    where: {
      ...(scope.userId ? { userId: scope.userId } : {}),
      fireAt: { lte: now },
      status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] },
    },
    include: {
      attempts: true,
      user: { include: { preference: true } },
      task: true,
    },
  });

  let processed = 0;
  reminders: for (const reminder of due) {
    if (reminder.task && (reminder.task.deletedAt || ['COMPLETED', 'CANCELLED'].includes(reminder.task.status))) {
      await cancelTaskReminders(prisma, reminder.userId, reminder.task.id);
      continue;
    }
    // A worker that lost the provider response cannot safely resend. Settle an
    // abandoned claim as unknown after five minutes and retain it for inspection.
    const pending = reminder.attempts.find(a => a.generation === reminder.generation && a.status === 'SENDING');
    if (pending) {
      if (+now - +pending.createdAt >= 300_000) {
        await prisma.$transaction(async tx => {
          const claimed = await tx.notificationAttempt.updateMany({ where: { id: pending.id, status: 'SENDING' },
            data: { status: 'UNKNOWN', failureReason: 'DELIVERY_UNCONFIRMED' } });
          if (claimed.count) await tx.reminder.updateMany({ where: { id: reminder.id, generation: reminder.generation,
            status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] } }, data: { status: 'FAILED' } });
        });
      }
      continue;
    }
    const prefs = reminder.user.preference;
    if (!prefs) continue;
    const escalation: EscalationPrefs = {
      // Per-task pop-up preferences narrow the account-wide push setting.
      pushEnabled: prefs.pushEnabled && (reminder.task?.notifyPush ?? true),
      // Email is reserved for the single 6 a.m. daily briefing, including legacy queued reminders.
      emailEnabled: false,
      smsEnabled: prefs.smsEnabled,
      escalateToEmailMinutes: prefs.escalateToEmailMinutes,
      escalateToSmsMinutes: prefs.escalateToSmsMinutes,
      critical: reminder.critical,
    };
    // `failureReason` is what tells a channel that can never work for this account from one that is
    // merely down, so it decides whether to move on or to retry.
    // Only this occurrence's attempts count; those made before the reminder was moved are history.
    let history: Attempt[] = reminder.attempts.filter((a) => a.generation === reminder.generation).map((a) => ({
      channel: a.channel as Channel,
      status: a.status as Attempt['status'],
      createdAt: a.createdAt,
      sentAt: a.sentAt,
      failureReason: a.failureReason,
    }));
    // A channel that can never work for this account is given up without waiting for the next tick, so
    // an account with no push subscription can still get an enabled critical SMS. One hop per channel at
    // most, so a tick stays bounded however badly delivery is going.
    for (let hop = 0; hop < 3; hop += 1) {
      const channel = nextEscalationChannel(escalation, history, now);
      if (!channel) break;

      const eligible = {
        id: reminder.id, userId: reminder.userId, generation: reminder.generation, fireAt: { lte: now },
        status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] },
        OR: [{ taskId: null }, { task: { deletedAt: null, status: { notIn: ['COMPLETED', 'CANCELLED'] } } }],
      } satisfies Prisma.ReminderWhereInput;
      const retryCount = history.filter(item => item.channel === channel && item.status === 'FAILED').length;
      const attemptId = createHash('sha256').update(JSON.stringify([reminder.id, reminder.generation, channel, retryCount])).digest('hex');
      try {
        const claimed = await prisma.$transaction(async tx => {
          // Lock the occurrence before checking history. A competing worker may have
          // selected a different channel, so a unique per-channel ID alone is insufficient.
          const locked = await tx.reminder.updateMany({ where: eligible, data: { updatedAt: new Date() } });
          if (!locked.count) return false;
          const attempts = await tx.notificationAttempt.count({ where: { reminderId: reminder.id, generation: reminder.generation } });
          if (attempts !== history.length) return false;
          await tx.notificationAttempt.create({ data: {
            id: attemptId, reminderId: reminder.id, generation: reminder.generation,
            channel, retryCount, createdAt: now, status: 'SENDING',
          } });
          return true;
        });
        if (!claimed) continue reminders;
      } catch (error) {
        if ((error as { code?: string }).code === 'P2002') continue reminders;
        throw error;
      }
      // Release the database lock before contacting a provider. Only the live
      // claim may send, including after cancellation, timeout or rescheduling.
      const claim = { id: attemptId, status: 'SENDING' };
      const current = await prisma.reminder.findFirst({ where: { ...eligible, attempts: { some: claim } }, select: { id: true } });
      if (!current) {
        await prisma.notificationAttempt.updateMany({ where: claim, data: { status: 'CANCELLED' } });
        continue reminders;
      }
      const healthStarted = performance.now();
      const title = reminder.task?.title ?? 'Harbor reminder';
      const body = reminder.offsetLabel;
      let result: { id: string; status: 'SENT' | 'FAILED'; reason?: string } = { id: '', status: 'FAILED', reason: 'unknown' };
      if (channel === 'push') {
        const shopping = /^shopping-(?:ready|wait):([a-f0-9]{64})$/.exec(reminder.idempotencyKey);
        result = await pushProvider.send({ userId: reminder.userId, title, body, ...(shopping ? {url:'/shopping/agent?list='+shopping[1]} : {}) });
      }
      if (channel === 'sms') result = prefs.phoneNumber
        ? await smsProvider.send({ to: prefs.phoneNumber, text: `${title}: ${body}` })
        : { id: '', status: 'FAILED', reason: SMS_NO_PHONE_NUMBER };

      // Stamped from the tick's own clock so the backoff reads the same timeline the scheduler runs
      // on, rather than the database's separate `now()`.
      const attempt: Attempt = { channel, status: result.status, createdAt: now, sentAt: result.status === 'SENT' ? now : null, failureReason: result.reason ?? null };
      const finished = await prisma.notificationAttempt.updateMany({
        where: claim,
        data: { status: result.status, failureReason: result.reason, providerId: result.id, sentAt: attempt.sentAt },
      });
      if (!finished.count) continue reminders;
      history = [...history, attempt];
      await recordEvent({kind:'job',service:'Task reminder',operation:reminder.id,status:result.status==='SENT'?200:500,durationMs:performance.now()-healthStarted,errorCode:result.status==='SENT'?undefined:'DELIVERY_FAILED'});
      inc(result.status === 'SENT' ? 'notifications.sent' : 'notifications.failed');
      inc(`notifications.${channel}`);
      log('info', 'reminder.attempt', { channel, status: result.status, retry: reminder.status === 'RETRYING' });
      processed += 1;
      // Only a dead channel hands over inside this tick; a transient failure waits out its backoff.
      if (result.status === 'SENT' || !isPermanentFailure(result.reason)) break;
    }

    // FAILED is reserved for a reminder that never reached the user at all. One that did stays QUEUED
    // while a later channel may still escalate, then ends DELIVERED, which leaves the due query.
    const exhausted = escalationExhausted(escalation, history);
    const status = anyDelivered(history) ? (exhausted ? 'DELIVERED' : 'QUEUED')
      : exhausted ? 'FAILED'
      : 'RETRYING';
    // Scoped to the generation read above: a reminder moved while this tick was sending keeps the new
    // occurrence's SCHEDULED status rather than taking the old one's outcome.
    const settled = status !== reminder.status && (await prisma.reminder.updateMany({ where: { id: reminder.id, generation: reminder.generation, status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] } }, data: { status } })).count > 0;
    if (settled && status === 'FAILED') { log('info', 'reminder.exhausted', { attempts: history.length }); inc('reminders.exhausted'); }
  }
  inc('reminders.ticked', processed);
  return { processed, scanned: due.length };
}

export async function acknowledgeReminder(userId: string, reminderId: string) {
  const reminder = await prisma.reminder.findFirst({ where: { id: reminderId, userId }, include: { task: { select: { lifeReminderType: true } } } });
  if (!reminder) throw new Error('NOT_FOUND');
  await prisma.reminder.update({
    where: { id: reminderId },
    data: { status: 'CANCELLED', acknowledgedAt: new Date() },
  });
  await prisma.notificationAttempt.create({
    data: { reminderId, generation: reminder.generation, channel: 'push', status: 'OPENED', openedAt: new Date() },
  });
  if (reminder.task?.lifeReminderType) inc('life_reminder_notification_opened');
}

export const tickReminders = (...args: Parameters<typeof tickRemindersImpl>) => measuredJob('Reminder scheduler', () => tickRemindersImpl(...args));

/** Retain notification history while making all pending deliveries ineligible. */
export async function cancelTaskReminders(db: ReminderDb, userId: string, taskId: string) {
  await db.reminder.updateMany({ where: { userId, taskId, status: { in: ['SCHEDULED', 'QUEUED', 'RETRYING'] } },
    data: { status: 'CANCELLED', generation: { increment: 1 } } });
}
