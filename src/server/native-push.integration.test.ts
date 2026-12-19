import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prisma } from './db';
import { createSession, revokeSession } from './session-store';
import { nativePush, checkNativeReceipts } from './native-push';
import { POST, DELETE } from '@/app/api/native-push/route';
import { pushProvider } from '@/providers';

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
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await prisma.user.delete({ where: { id: auth.id } });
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
