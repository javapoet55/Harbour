import * as Notifications from 'expo-notifications';
import { registerNativePush } from './nativePush';
import { getApi } from '../api';
import { notificationPermission } from './notificationPermission';

jest.mock('expo-constants', () => ({ easConfig: { projectId: 'test-project' } }));
jest.mock('../api', () => {
  const client = { post: jest.fn(), del: jest.fn() };
  return { getApi: () => client };
});
jest.mock('expo-notifications', () => ({
  getExpoPushTokenAsync: jest.fn(async () => ({ data: 'expo-test' })),
}));
jest.mock('./notificationPermission', () => ({
  ensureReminderChannel: jest.fn(),
  notificationPermission: jest.fn(async () => 'authorized'),
}));
beforeEach(() => jest.clearAllMocks());
it('registers for the signed-in owner using the EAS project and rotated token', async () => {
  const device = { type: 'ios' as const, data: 'rotated' };
  await registerNativePush('owner', true, () => true, device);
  expect(Notifications.getExpoPushTokenAsync).toHaveBeenCalledWith({
    projectId: 'test-project',
    devicePushToken: device,
  });
  expect(getApi().post).toHaveBeenCalledWith('/api/native-push', {
    owner: 'owner',
    platform: expect.any(String),
    token: 'expo-test',
  });
});
it('removes registration if permission is revoked or push disabled', async () => {
  jest.mocked(notificationPermission).mockResolvedValueOnce('denied');
  await registerNativePush('owner', true, () => true);
  await registerNativePush('owner', false, () => true);
  expect(getApi().del).toHaveBeenCalledTimes(2);
  expect(getApi().post).not.toHaveBeenCalled();
});
it('discards an in-flight registration after logout', async () => {
  let calls = 0;
  await registerNativePush('owner', true, () => ++calls < 4);
  expect(getApi().post).not.toHaveBeenCalled();
});
