import { EventEmitter } from 'node:events';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { appleAlertPayload, sendApplePush } from './apple-push';

const connect = vi.hoisted(() => vi.fn());
vi.mock('node:http2', () => ({ connect }));
afterEach(() => { vi.unstubAllEnvs(); connect.mockReset(); });

it.each([
  ['87ef667d-83c1-4e44-b999-da36996d4cfd', 'apns-sandbox', 'https://api.sandbox.push.apple.com', 'com.pinslots.nexdo.preview', 200],
  ['ae671585-c210-4f49-b8f8-9047e9f38182', 'apns-production', 'https://api.push.apple.com', 'com.pinslots.nexdo', 410],
] as const)('sends only to the correct APNs environment %s', async (env, platform, host, topic, status) => {
  vi.stubEnv('RAILWAY_ENVIRONMENT_ID', env);
  vi.stubEnv('APNS_KEY_ID', 'TESTKEY');
  vi.stubEnv('APNS_TEAM_ID', 'TESTTEAM');
  vi.stubEnv('APNS_PRIVATE_KEY', generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey
    .export({ type: 'pkcs8', format: 'pem' }).toString());
  const token = 'af'.repeat(32);
  const end = vi.fn(() => stream.emit('response', { ':status': status }));
  const stream: EventEmitter = Object.assign(new EventEmitter(), { end });
  const request = vi.fn((_headers: Record<string,string>) => stream);
  connect.mockReturnValue(Object.assign(new EventEmitter(), { request, destroy: vi.fn() }));
  await sendApplePush('other', token, false);
  await sendApplePush(platform === 'apns-sandbox' ? 'apns-production' : 'apns-sandbox', token, false);
  expect(connect).not.toHaveBeenCalled();
  const result = await sendApplePush(platform, token, false);
  expect(connect).toHaveBeenCalledWith(host);
  expect(request.mock.calls[0][0]).toMatchObject({
    ':method': 'POST', ':path': '/3/device/' + token, 'apns-topic': topic,
    'apns-push-type': 'alert', authorization: expect.stringMatching(/^bearer /),
  });
  expect(end).toHaveBeenCalledWith(JSON.stringify({
    aps: { alert: { title: 'NexDo', body: 'You have a new notification. Open NexDo to review it.' }, sound: 'default' },
    nexdoRemote: 'notification',
  }));
  expect(result).toEqual(status === 200 ? { accepted: expect.stringMatching(/^apns:/) } : { status });
});

it.each(['task', 'event'] as const)('includes only the one-line %s title and exact destination', kind => {
  const payload = appleAlertPayload(false, { userId: 'owner-secret', title: 'Review\n  schedule', body: 'private notes', reminder: { kind, id: 'item_123' } });
  expect(payload).toMatchObject({ aps: { alert: { title: kind === 'task' ? 'Task reminder' : 'Event reminder', body: 'Review schedule' } }, nexdoRemote: 'reminder', reminderKind: kind, reminderID: 'item_123', reminderOwner: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(JSON.stringify(payload)).not.toContain('private notes');
  expect(JSON.stringify(payload)).not.toContain('owner-secret');
});
it('bounds long titles and keeps invalid routes and shopping generic', () => {
  const input = { userId: 'owner', title: '😀'.repeat(200), body: 'notes', reminder: { kind: 'task' as const, id: 'item' } };
  expect(Array.from(appleAlertPayload(false, input).aps.alert.body)).toHaveLength(110);
  expect(appleAlertPayload(true, input).nexdoRemote).toBe('shopping');
  expect(appleAlertPayload(false, { ...input, reminder: { kind: 'task', id: '../item' } }).nexdoRemote).toBe('notification');
});

