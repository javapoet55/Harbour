import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prisma } from '@/server/db';
import type { Prisma } from '@/generated/prisma';
import { parseShopping } from '@/server/shopping/domain';
import {
  configured,
  ExecuteError,
  submitEmail,
  type MailProvider,
  type Submission,
} from '@/server/execute-email/provider';
import { checkOccurrenceAvailability } from '@/server/availability';
import { ScheduleWarning } from '@/lib/schedule-warning';
import { smsProvider } from '@/providers';
import {
  approval,
  contacts,
  destination,
  digest,
  occurrences,
  reply,
  requireAgent,
  scheduleInput,
  selection,
  smsAvailable,
  title,
} from './domain';

const include = {
  list: {
    select: {
      revision: true,
      completedAt: true,
      items: {
        orderBy: { sortOrder: 'asc' as const },
        select: { quantity: true, name: true, size: true, brand: true, checked: true },
      },
    },
  },
  task: { select: { status: true, updatedAt: true } },
  event: { select: { startAt: true, endAt: true, updatedAt: true, timeZone: true } },
};
const active = { deletedAt: null, status: { notIn: ['COMPLETED', 'CANCELLED'] } };
const conflict = (message: string) => new ExecuteError(message, 409);
const endTime = (start: Date) => new Date(+start + 30 * 60000);

export async function schedule(
  userId: string,
  input: z.infer<typeof scheduleInput>,
  allowScheduleConflict = false,
) {
  requireAgent();
  const rows = parseShopping(input.groceries);
  if (!rows.length) throw new ExecuteError('Add at least one grocery.');
  const dates = occurrences(input).map((slot) => ({
    ...slot,
    id: digest(JSON.stringify(['shopping-agent', userId, slot.start])),
  }));
  const scheduleHash = digest(JSON.stringify([input.timeZone, rows]));
  if (!allowScheduleConflict) {
    const scheduled = await prisma.shoppingTrip.findMany({
      where: { listId: { in: dates.map((d) => d.id) }, list: { userId } },
      select: { listId: true },
    });
    const saved = new Set(scheduled.map((t) => t.listId));
    const pending = dates
      .filter((d) => !saved.has(d.id))
      .map((d) => ({ startAt: d.start, endAt: endTime(d.start) }));
    if (pending.length) {
      const warnings = await checkOccurrenceAvailability(userId, pending);
      if (warnings.length) throw new ScheduleWarning(warnings);
    }
  }
  return prisma.$transaction(
    async (tx) => {
      const ids: string[] = [];
      const newEvents: string[] = [];
      for (const { day, start, id } of dates) {
        const existing = await tx.shoppingTrip.findUnique({ where: { listId: id } });
        if (existing && existing.scheduleHash !== scheduleHash)
          throw conflict(
            'A shopping trip already occupies this time. Open its list to change the groceries.',
          );
        if (!existing) {
          if (+start <= Date.now()) throw new ExecuteError('Choose a future shopping time.');
          const notes = '/shopping/agent?list=' + id;
          await tx.shoppingList.create({
            data: {
              id,
              userId,
              title,
              date: day,
              timeZone: input.timeZone,
              items: { create: rows.map((item, sortOrder) => ({ ...item, id: randomUUID(), sortOrder })) },
            },
          });
          const event = await tx.calendarEvent.create({
            data: {
              id: 'shopping-event-' + id,
              userId,
              title,
              notes,
              startAt: start,
              endAt: endTime(start),
              timeZone: input.timeZone,
            },
          });
          const task = await tx.task.create({
            data: {
              id: 'shopping-task-' + id,
              userId,
              title,
              notes,
              status: 'PLANNED',
              startAt: start,
              dueAt: start,
              timeZone: input.timeZone,
              calendarEventId: event.id,
            },
          });
          newEvents.push(event.id);
          await tx.shoppingTrip.create({
            data: { listId: id, scheduleHash, taskId: task.id, eventId: event.id },
          });
        }
        ids.push(id);
      }
      return { ids, newEvents };
    },
    { isolationLevel: 'Serializable' },
  );
}
async function tripFor(db: Prisma.TransactionClient, userId: string, listId: string) {
  const trip = await db.shoppingTrip.findFirst({
    where: {
      listId,
      list: { userId },
      task: { userId, deletedAt: null },
      event: { userId, deletedAt: null },
    },
    include,
  });
  if (!trip) throw new ExecuteError('Shopping trip not found.', 404);
  return trip;
}
export async function snapshot(userId: string, listId: string) {
  requireAgent();
  const trip = await tripFor(prisma, userId, listId);
  const accounts = await prisma.executeEmailAccount.findMany({
    where: { userId },
    select: { provider: true, email: true, connectionKey: true },
  });
  return {
    listId,
    items: trip.list.items.map(({ name, quantity, size, brand }) => ({ name, quantity, size, brand })),
    startAt: trip.event.startAt,
    taskVersion: trip.task.updatedAt,
    eventVersion: trip.event.updatedAt,
    timeZone: trip.event.timeZone,
    submission:
      trip.submission === 'SENDING' && trip.submittedAt && Date.now() - Number(trip.submittedAt) > 600000
        ? 'UNCERTAIN'
        : trip.submission,
    overdue:
      trip.response === 'WAITING' &&
      ['ACCEPTED', 'SENDING', 'UNCERTAIN'].includes(trip.submission) &&
      !!trip.submittedAt &&
      Date.now() - Number(trip.submittedAt) >= 86400000,
    response: trip.response,
    storeName: trip.storeName,
    recipient: trip.recipient,
    sender: trip.sender,
    channel: trip.channel,
    sentItems: trip.sentItems,
    submittedAt: trip.submittedAt,
    pickupAt: trip.pickupAt,
    contacts: contacts(),
    accounts: accounts.filter((a) => configured(a.provider as MailProvider)),
    sms: smsAvailable(),
  };
}
async function envelope(
  db: Prisma.TransactionClient,
  userId: string,
  choice: z.infer<typeof selection>,
  token: string,
) {
  const trip = await tripFor(db, userId, choice.listId);
  if (
    trip.list.completedAt ||
    ['COMPLETED', 'CANCELLED'].includes(trip.task.status) ||
    !['DRAFT', 'FAILED'].includes(trip.submission)
  )
    throw conflict('This trip is closed or has already been submitted. Refresh its status.');
  const sms = choice.provider === 'sms';
  const manual = choice.customRecipient !== undefined;
  const store = manual ? undefined : contacts().find((c) => c.store === choice.store);
  const recipient = manual ? choice.customRecipient : sms ? store?.sms : store?.email;
  if (manual && !destination[sms ? 'sms' : 'email'].safeParse(recipient).success)
    throw new ExecuteError(sms ? 'Enter the store number with country code, e.g. +14155550123.' : 'Enter a valid store email address.');
  if (!recipient) throw new ExecuteError('Choose a verified store contact.');
  const account = sms
    ? null
    : await db.executeEmailAccount.findFirst({
        where: { userId, provider: choice.provider, connectionKey: choice.connectionKey },
      });
  if (sms ? !smsAvailable() : !account || !configured(choice.provider as MailProvider))
    throw conflict('The selected sender is unavailable.');
  const sender = sms ? process.env.TWILIO_FROM_NUMBER! : account!.email;
  const items = trip.list.items
    .filter((i) => !i.checked)
    .map((i) => [i.quantity, i.size, i.brand, i.name].filter(Boolean).join(' '));
  if (!items.length) throw conflict('Add at least one unchecked item.');
  const origin = new URL(process.env.APP_URL || 'https://app.nexdoapp.com');
  if (origin.protocol !== 'https:') throw new ExecuteError('Configure an HTTPS confirmation origin.', 503);
  const body = [
    'Grocery pickup request for ' + choice.store,
    '',
    ...items.map((i) => '• ' + i),
    '',
    'Please confirm this request and give a pickup time. When the groceries are ready, use the same link to mark them ready.',
    origin.origin + '/api/shopping-agent/store#' + token,
  ].join('\n');
  if (body.length > (sms ? 1600 : 10000)) throw new ExecuteError('List is too long for this channel.');
  const message = { sender, recipient, subject: title, body };
  return {
    ...message,
    items: items.join('\n'),
    token,
    hash: digest(
      JSON.stringify([
        manual ? 'manual' : 'directory',
        choice.listId,
        choice.store,
        choice.provider,
        choice.connectionKey,
        trip.list.revision,
        trip.task.updatedAt,
        trip.submittedAt,
        message,
      ]),
    ),
  };
}
export async function preview(userId: string, choice: z.infer<typeof selection>) {
  requireAgent();
  choice = selection.parse(choice);
  return prisma.$transaction(
    async (tx) => {
      const message = await envelope(tx, userId, choice, randomBytes(32).toString('hex'));
      await tx.shoppingTrip.update({ where: { listId: choice.listId }, data: { reviewHash: message.hash } });
      return message;
    },
    { isolationLevel: 'Serializable' },
  );
}
export async function send(userId: string, input: z.infer<typeof approval>) {
  requireAgent();
  input = approval.parse(input);
  const message = await prisma.$transaction(
    async (tx) => {
      const message = await envelope(tx, userId, input, input.token);
      if (message.hash !== input.hash) throw conflict('The list, task or contact changed. Review again.');
      const claimed = await tx.shoppingTrip.updateMany({
        where: { listId: input.listId, reviewHash: input.hash, submission: { in: ['DRAFT', 'FAILED'] } },
        data: {
          submission: 'SENDING',
          storeName: input.store,
          recipient: message.recipient,
          sender: message.sender,
          channel: input.provider,
          sentItems: message.items,
          reviewHash: input.hash,
          tokenHash: digest(input.token),
          submittedAt: new Date(),
          expiresAt: new Date(Date.now() + 7 * 86400000),
        },
      });
      if (claimed.count !== 1) throw conflict('This request has already been claimed.');
      const trip = await tx.shoppingTrip.findUniqueOrThrow({ where: { listId: input.listId } });
      const fireAt = new Date(Date.now() + 86400000);
      await tx.reminder.upsert({
        where: { idempotencyKey: 'shopping-wait:' + trip.listId },
        update: { fireAt, status: 'SCHEDULED', generation: { increment: 1 } },
        create: {
          userId,
          taskId: trip.taskId,
          idempotencyKey: 'shopping-wait:' + trip.listId,
          channelPlan: 'push',
          fireAt,
          offsetLabel: 'No store confirmation yet. Open Shopping List Agent to follow up.',
        },
      });
      return message;
    },
    { isolationLevel: 'Serializable' },
  );
  let result: Submission;
  try {
    if (input.provider === 'sms') {
      const sent = await smsProvider.send({ to: message.recipient, text: message.body });
      result = {
        status:
          sent.status === 'SENT' && sent.id && !/^(mock-sms-|twilio-)/.test(sent.id)
            ? 'ACCEPTED'
            : /^Twilio (400|401|403|404|413|422|429)$/.test(sent.reason || '')
              ? 'FAILED'
              : 'UNCERTAIN',
        receipt: sent.id,
        message: '',
      };
    } else {
      result = await submitEmail({
        userId,
        provider: input.provider,
        connectionKey: input.connectionKey,
        recipient: message.recipient,
        subject: title,
        body: message.body,
        id: input.listId,
        shoppingReview: input.hash,
      });
    }
  } catch {
    // The request may already have reached the store. Keep the confirmation
    // link active and never unlock a second submission on an ambiguous result.
    result = { status: 'UNCERTAIN', message: 'Check with the store before taking further action.' };
  }
  await prisma.$transaction(
    async (tx) => {
      await tx.shoppingTrip.updateMany({
        where: { listId: input.listId, submission: 'SENDING', reviewHash: input.hash },
        data: {
          submission: result.status,
          providerReceipt: result.receipt,
          ...(result.status === 'FAILED' ? { tokenHash: null, reviewHash: null } : {}),
        },
      });
      if (result.status === 'FAILED')
        await tx.reminder.updateMany({
          where: { idempotencyKey: 'shopping-wait:' + input.listId },
          data: { status: 'CANCELLED' },
        });
    },
    { isolationLevel: 'Serializable' },
  );
  return { submission: result.status };
}
export async function storeReply(input: z.infer<typeof reply>) {
  requireAgent();
  return prisma.$transaction(
    async (tx) => {
      const trip = await tx.shoppingTrip.findFirst({
        where: {
          tokenHash: digest(input.token),
          expiresAt: { gt: new Date() },
          submission: { in: ['SENDING', 'ACCEPTED', 'UNCERTAIN'] },
          task: active,
          list: { completedAt: null },
          event: { deletedAt: null },
        },
        include: { task: true },
      });
      if (!trip) throw new ExecuteError('This confirmation link is unavailable.', 404);
      const ready = input.action === 'ready';
      if (ready && trip.response === 'WAITING') throw conflict('Confirm a pickup time first.');
      const pickupAt = input.action === 'confirm' ? new Date(input.pickupAt) : trip.pickupAt;
      if (trip.response === 'READY' && !ready) throw conflict('This order is already ready.');
      if (
        trip.response === 'READY' ||
        (!ready && trip.response === 'CONFIRMED' && Number(trip.pickupAt) === Number(pickupAt))
      )
        return { ok: true };
      if (!ready && Number(pickupAt) > Date.now() + 30 * 86400000)
        throw new ExecuteError('Choose a pickup time within 30 days.');
      if (!ready && Number(pickupAt) < Date.now()) throw new ExecuteError('Choose a future pickup time.');
      const changed = await tx.shoppingTrip.updateMany({
        where: { listId: trip.listId, response: trip.response },
        data: {
          response: ready ? 'READY' : 'CONFIRMED',
          pickupAt,
          ...(!ready && pickupAt
            ? { expiresAt: new Date(Math.max(Number(trip.expiresAt), +pickupAt + 86400000)) }
            : {}),
        },
      });
      if (!changed.count) throw conflict('Response changed. Try again.');
      await tx.reminder.updateMany({
        where: { idempotencyKey: 'shopping-wait:' + trip.listId },
        data: { status: 'CANCELLED' },
      });
      if (ready)
        await tx.reminder.create({
          data: {
            userId: trip.task.userId,
            taskId: trip.taskId,
            fireAt: new Date(),
            channelPlan: 'push',
            idempotencyKey: 'shopping-ready:' + trip.listId,
            offsetLabel: 'Your store confirmed your groceries are ready for pickup.',
          },
        });
      return { ok: true };
    },
    { isolationLevel: 'Serializable' },
  );
}
export async function applyPickup(
  userId: string,
  listId: string,
  pickup: string,
  version: string,
  taskVersion: string,
) {
  requireAgent();
  return prisma.$transaction(
    async (tx) => {
      const trip = await tripFor(tx, userId, listId);
      if (
        !trip.pickupAt ||
        +trip.pickupAt !== Date.parse(pickup) ||
        trip.event.updatedAt.toISOString() !== version ||
        trip.task.updatedAt.toISOString() !== taskVersion ||
        ['COMPLETED', 'CANCELLED'].includes(trip.task.status)
      )
        throw conflict('Pickup or event changed. Review again.');
      const duration = +trip.event.endAt - +trip.event.startAt;
      await tx.task.update({
        where: { id: trip.taskId },
        data: { startAt: trip.pickupAt, dueAt: trip.pickupAt, durationMin: Math.round(duration / 60000) },
      });
      await tx.calendarEvent.update({
        where: { id: trip.eventId },
        data: { startAt: trip.pickupAt, endAt: new Date(+trip.pickupAt + duration) },
      });
      return trip.eventId;
    },
    { isolationLevel: 'Serializable' },
  );
}
