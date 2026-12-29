import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { createSession, revokeSession } from './session-store';
import { nativePush, checkNativeReceipts } from './native-push';
import { POST, DELETE } from '@/app/api/native-push/route';
import { pushProvider } from '@/providers';
import * as apple from './apple-push';
import { POST as testPush } from '@/app/api/native-push/test/route';

const auth = vi.hoisted(() => ({ id: '', sessionId: '', preference: { pushEnabled: true } }));
vi.mock('@/server/auth', () => ({ requireUser: async () => auth }));
vi.mock('@/server/session', () => ({
  readSession: async () => ({ sessionId: auth.sessionId, userId: auth.id }),
}));
const send = vi.fn();
const token = 'ExponentPushToken[exampleToken12]';
const register = (value = token, owner = auth.id) =>
  POST(
    new Request('https://example.test/api/native-push', {
      method: 'POST',
      body: JSON.stringify({ owner, token: value, platform: 'ios' }),
    }),
  );
const message = () => ({ userId: auth.id, title: 'PRIVATE TITLE', body: 'PRIVATE NOTES' });
beforeEach(async () => {
  vi.stubGlobal('fetch', send.mockReset());
  vi.stubEnv('HARBOR_CREDENTIAL_ENCRYPTION_KEY', 'c'.repeat(64));
  auth.id = (
    await prisma.user.create({
      data: {
        email: crypto.randomUUID() + '@example.test',
        passwordHash: 'unused',
        name: 'Test',
        emailVerifiedAt: new Date(),
        preference: { create: { pushEnabled: true } },
      },
    })
  ).id;
  auth.sessionId = (await createSession(auth.id)).id;
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.user.delete({ where: { id: auth.id } });
});
it('separates Apple and Expo devices, scopes Develop tests and retires only unregistered tokens', async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', '87ef667d-83c1-4e44-b999-da36996d4cfd');
  const device = 'ad'.repeat(32);
  const post = (platform: string, value = device) => POST(new Request('https://example.test/api/native-push', {
    method: 'POST', body: JSON.stringify({ platform, token: value, owner: auth.id }),
  }));
  const test = () => testPush(new Request('https://example.test/api/native-push/test', {
    method: 'POST', body: JSON.stringify({ owner: auth.id }),
  }));
  await register();
  auth.sessionId = (await createSession(auth.id)).id;
  expect((await post('apns-production')).status).toBe(400);
  expect((await post('apns-sandbox', token)).status).toBe(400);
  expect((await post('apns-sandbox')).ok).toBe(true);
  const push = vi.spyOn(apple, 'sendApplePush').mockResolvedValue({ accepted: 'apns:ok' });
  expect((await test()).ok).toBe(true);
  expect((await test()).status).toBe(429);
  expect(push).toHaveBeenCalledWith('apns-sandbox', device, false);
  expect(send).not.toHaveBeenCalled();
  send.mockImplementation(async () => Response.json({ data: [{status: 'ok', id: crypto.randomUUID()}] }));
  push.mockResolvedValueOnce({ status: 503 }).mockResolvedValueOnce({ status: 410 });
  expect((await nativePush(message())).count).toBe(2);
  expect((await nativePush(message())).count).toBe(2);
  expect((await nativePush(message())).count).toBe(1);
  expect(JSON.stringify(send.mock.calls)).not.toContain(device);
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'ae671585-c210-4f49-b8f8-9047e9f38182');
  expect((await test()).status).toBe(404);
  expect((await post('apns-production')).ok).toBe(true);
});
it('rejects stale accounts and invalid registrations and cleans up on logout', async () => {
  expect((await register('wrong')).status).toBe(400);
  expect((await register(token, 'another')).status).toBe(400);
  expect((await register()).ok).toBe(true);
  expect((await register()).ok).toBe(true);
  expect(
    (await prisma.nativePushDevice.findUniqueOrThrow({ where: { sessionId: auth.sessionId } })).token,
  ).not.toBe(token);
  await revokeSession(auth.sessionId);
  expect((await nativePush(message())).count).toBe(0);
  expect(send).not.toHaveBeenCalled();
});
it('delivers once to each distinct active device without VAPID or private content', async () => {
  await register();
  auth.sessionId = (await createSession(auth.id)).id;
  await register('ExpoPushToken[AndroidFixture]');
  send.mockResolvedValueOnce(
    Response.json({
      data: [
        { id: 'ticket1', status: 'ok' },
        { id: 'ticket2', status: 'ok' },
      ],
    }),
  );
  expect(await pushProvider.send(message())).toMatchObject({
    status: 'SENT',
    id: 'expo:ticket1,expo:ticket2',
  });
  const body = send.mock.calls[0][1].body;
  expect(body).not.toContain('PRIVATE');
  expect(
    JSON.parse(body)
      .map((p: { to: string }) => p.to)
      .sort(),
  ).toEqual(['ExpoPushToken[AndroidFixture]', token].sort());
  send.mockResolvedValueOnce(
    Response.json({
      data: {
        ticket1: { status: 'error', details: { error: 'DeviceNotRegistered' } },
        ticket2: { status: 'ok' },
      },
    }),
  );
  await checkNativeReceipts(new Date(Date.now() + 960000));
  expect(await prisma.nativePushDevice.count({ where: { session: { userId: auth.id } } })).toBe(1);
});
it('rotates tokens and unregisters a revoked permission without sending to the prior token', async () => {
  await register();
  await register('ExpoPushToken[NewDeviceToken]');
  send.mockResolvedValueOnce(Response.json({ data: [{ id: 'ticket3', status: 'ok' }] }));
  await nativePush({
    ...message(),
    url: '/shopping/agent?list=private',
    body: 'Your order is ready for pickup.',
  });
  expect(send.mock.calls[0][1].body).toContain('ready for pickup');
  expect(send.mock.calls[0][1].body).not.toContain(token);
  await DELETE();
  expect((await nativePush(message())).count).toBe(0);
});
it('excludes inactive sessions and disabled accounts', async () => {
  await register();
  await prisma.userPreference.update({ where: { userId: auth.id }, data: { pushEnabled: false } });
  expect((await nativePush(message())).count).toBe(0);
  await prisma.userPreference.update({ where: { userId: auth.id }, data: { pushEnabled: true } });
  await prisma.userSession.update({ where: { id: auth.sessionId }, data: { expiresAt: new Date(0) } });
  expect((await nativePush(message())).count).toBe(0);
  expect(send).not.toHaveBeenCalled();
});

it.each(['task', 'event'] as const)('sends an owned %s reminder only to the active sandbox device', async kind => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', '87ef667d-83c1-4e44-b999-da36996d4cfd');
  const item = kind === 'task'
    ? await prisma.task.create({ data: { userId: auth.id, title: 'Task preview' } })
    : await prisma.calendarEvent.create({ data: { userId: auth.id, title: 'Event preview', startAt: new Date(), endAt: new Date(Date.now()+3600000) } });
  const device = 'ad'.repeat(32);
  expect((await POST(new Request('https://example.test/api/native-push', {
    method: 'POST', body: JSON.stringify({ platform: 'apns-sandbox', token: device, owner: auth.id }),
  }))).ok).toBe(true);
  const push = vi.spyOn(apple, 'sendApplePush').mockResolvedValue({ accepted: 'apns:ok' });
  const test = (id: string) => testPush(new Request('https://example.test/api/native-push/test', {
    method: 'POST', body: JSON.stringify({ owner: auth.id, reminderKind: kind, reminderID: id }),
  }));
  expect((await test('not-owned')).status).toBe(404);
  expect(push).not.toHaveBeenCalled();
  expect((await test(item.id)).ok).toBe(true);
  expect(push).toHaveBeenCalledWith('apns-sandbox', device, false, {
    userId: auth.id, title: item.title, body: '', reminder: { kind, id: item.id },
  });
  expect(send).not.toHaveBeenCalled();
});
