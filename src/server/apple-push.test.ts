import { EventEmitter } from 'node:events';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { sendApplePush } from './apple-push';

const connect = vi.hoisted(() => vi.fn());
vi.mock('node:http2', () => ({ connect }));
afterEach(() => { vi.unstubAllEnvs(); connect.mockReset(); });

it.each([
  ['ae671585-c210-4f49-b8f8-9047e9f38182', 'apns-production', 'https://api.sandbox.push.apple.com', 200, 'af'],
  ['ae671585-c210-4f49-b8f8-9047e9f38182', 'apns-production', 'https://api.push.apple.com', 400, 'bc'],
  ['87ef667d-83c1-4e44-b999-da36996d4cfd', 'apns-sandbox', 'https://api.sandbox.push.apple.com', 200],
  ['ae671585-c210-4f49-b8f8-9047e9f38182', 'apns-production', 'https://api.push.apple.com', 410],
] as const)('sends only to the correct APNs environment %s', async (env, platform, host, status, pin?: string) => {
  vi.stubEnv('NEXDO_SANDBOX_TOKEN_SHA256', pin ? createHash('sha256').update(pin.repeat(32)).digest('hex') : '');
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', env);
  vi.stubEnv('APNS_KEY_ID', 'TESTKEY');
  vi.stubEnv('APNS_TEAM_ID', 'TESTTEAM');
  vi.stubEnv('APNS_PRIVATE_KEY', generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    .export({ type: 'pkcs8', format: 'pem' }).toString());
  vi.stubEnv('NEXDO_SANDBOX_KEY_ID', 'PINNEDKEY');
  vi.stubEnv('NEXDO_SANDBOX_PRIVATE_KEY', generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    .export({ type: 'pkcs8', format: 'pem' }).toString());
  const token = 'af'.repeat(32);
  const end = vi.fn(() => stream.emit('response', { ':status': status }));
  const stream: EventEmitter = Object.assign(new EventEmitter(), { end });
  const request = vi.fn((_headers: Record<string,string>) => stream);
  connect.mockReturnValue(Object.assign(new EventEmitter(), { request, destroy: vi.fn() }));
  await sendApplePush('other', token, false);
  await sendApplePush(platform === 'apns-production' ? 'apns-sandbox' : 'apns-production', token, false);
  await sendApplePush(platform, 'invalid', false);
  expect(connect).not.toHaveBeenCalled();
  const result = await sendApplePush(platform, token, false);
  expect(connect).toHaveBeenCalledWith(host);
  expect(request.mock.calls[0][0]).toMatchObject({
    ':method': 'POST', ':path': '/3/device/' + token, 'apns-topic': 'com.pinslots.nexdo',
    'apns-push-type': 'alert', authorization: expect.stringMatching(/^bearer /),
  });
  const jwtHeader = request.mock.calls[0][0].authorization.split(' ')[1].split('.')[0];
  expect(JSON.parse(Buffer.from(jwtHeader, 'base64url').toString()).kid).toBe(pin === 'af' ? 'PINNEDKEY' : 'TESTKEY');
  expect(end).toHaveBeenCalledWith(JSON.stringify({
    aps: { alert: { title: 'NexDo', body: 'You have a new notification. Open NexDo to review it.' }, sound: 'default' },
    nexdoRemote: 'notification',
  }));
  expect(result).toEqual(status === 200 ? { accepted: expect.stringMatching(/^apns:/) } : { status });
});

it('never falls back to production credentials for a pinned device', async () => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', 'ae671585-c210-4f49-b8f8-9047e9f38182');
  const token = 'fe'.repeat(32);
  vi.stubEnv('NEXDO_SANDBOX_TOKEN_SHA256', createHash('sha256').update(token).digest('hex'));
  vi.stubEnv('NEXDO_SANDBOX_PRIVATE_KEY', '');
  await expect(sendApplePush('apns-production', token, false)).rejects.toThrow('APNs unavailable');
  expect(connect).not.toHaveBeenCalled();
});
