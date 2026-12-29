import { decryptCredential } from '@/lib/credentials';
import { prisma } from './db';
import { sessionIdleMs } from './session-store';
import type { PushMessage } from '@/providers/types';
import { log } from '@/lib/logger';
import { sendApplePush } from './apple-push';

type Ticket = { status?: string; id?: string; details?: { error?: string } };
async function expo<T>(path: 'send' | 'getReceipts', body: unknown): Promise<T> {
  const access = process.env.EXPO_ACCESS_TOKEN?.trim();
  const response = await fetch('https://exp.host/--/api/v2/push/' + path, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json', ...(access ? { Authorization: 'Bearer ' + access } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Expo unavailable');
  return (await response.json()).data;
}

export async function nativePush(message: PushMessage, testSessionId?: string) {
  const now = new Date();
  const devices = await prisma.nativePushDevice.findMany({
    where: {
      ...(testSessionId ? { sessionId: testSessionId, platform: 'apns-sandbox' } : {}),
      session: {
        userId: message.userId,
        expiresAt: { gt: now },
        lastSeenAt: { gt: new Date(+now - sessionIdleMs()) },
        user: { deletedAt: null, emailVerifiedAt: { not: null }, preference: { pushEnabled: true } },
      },
    },
    select: { id: true, token: true, platform: true },
  });
  const accepted: string[] = [];
  const shopping = message.url?.startsWith('/shopping/agent?') ?? false;
  const apple = devices.filter(d => d.platform.startsWith('apns-'));
  const expoDevices = devices.filter(d => d.platform === 'ios' || d.platform === 'android');
  await Promise.all(apple.map(async device => {
    try {
      const result = message.reminder
        ? await sendApplePush(device.platform, decryptCredential(device.token)!, shopping, message)
        : await sendApplePush(device.platform, decryptCredential(device.token)!, shopping);
      if ('accepted' in result) accepted.push(result.accepted);
      else {
        log('warn', 'push.apple_unconfirmed', { status: result.status });
        if (result.status === 410)
          await prisma.nativePushDevice.deleteMany({ where: { id: device.id } });
      }
    } catch {
      log('warn', 'push.apple_unconfirmed', { status: 0 });
    }
  }));
  for (let offset = 0; offset < expoDevices.length; offset += 100) {
    const batch = expoDevices.slice(offset, offset + 100);
    // No task content, customer identifiers or approval URLs on lock screens.
    const tickets = await expo<Ticket[]>(
      'send',
      batch.map((d) => ({
        to: decryptCredential(d.token),
        sound: 'default',
        channelId: 'reminders',
        ttl: 900,
        priority: 'high',
        title: 'NexDo',
        body: shopping
          ? message.body.includes('ready for pickup')
            ? 'Your order is ready for pickup.'
            : 'Check your shopping update.'
          : 'You have a new notification. Open NexDo to review it.',
        data: { nexdoRemote: shopping ? 'shopping' : 'notification' },
      })),
    ).catch(() => null);
    if (!Array.isArray(tickets)) {
      log('warn', 'push.native_unconfirmed', { count: batch.length });
      continue;
    }
    await Promise.all(
      batch.map(async (device, i) => {
        const ticket = tickets[i];
        if (ticket?.status === 'ok' && ticket.id) {
          accepted.push('expo:' + ticket.id);
          await prisma.nativePushReceipt
            .create({ data: { id: ticket.id, deviceId: device.id, checkAt: new Date(+now + 900000) } })
            .catch(() => log('warn', 'push.receipt_storage_failed', {}));
        } else {
          const reason = ticket?.details?.error;
          log('warn', 'push.native_rejected', { reason: reason || 'no_ticket' });
          if (reason === 'DeviceNotRegistered')
            await prisma.nativePushDevice.deleteMany({ where: { id: device.id } }).catch(() => undefined);
        }
      }),
    );
  }
  return { accepted, count: devices.length };
}

// Receipts are asynchronous. Never resend an accepted ticket on a missing receipt.
export async function checkNativeReceipts(now = new Date()) {
  await prisma.nativePushReceipt.deleteMany({ where: { createdAt: { lt: new Date(+now - 86400000) } } });
  const rows = await prisma.nativePushReceipt.findMany({
    where: { outcome: null, checkAt: { lte: now } },
    orderBy: { checkAt: 'asc' },
    take: 300,
  });
  if (!rows.length) return;
  const replies = await expo<Record<string, Ticket>>('getReceipts', { ids: rows.map((r) => r.id) });
  for (const r of rows) {
    const result = replies?.[r.id];
    if (result?.details?.error === 'DeviceNotRegistered') {
      await prisma.nativePushDevice.deleteMany({ where: { id: r.deviceId } });
    } else {
      const outcome = result?.status === 'ok' ? 'ACCEPTED' : result?.status === 'error' ? 'FAILED' : null;
      if (outcome === 'FAILED')
        log('warn', 'push.native_receipt_failed', { reason: result?.details?.error || 'unknown' });
      await prisma.nativePushReceipt.updateMany({
        where: { id: r.id, outcome: null },
        data: { outcome, checkAt: new Date(+now + 300000) },
      });
    }
  }
}
