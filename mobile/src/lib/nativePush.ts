import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { getApi } from '../api';
import {
  ensureReminderChannel,
  notificationPermission,
  requestNotificationPermission,
} from './notificationPermission';

const endpoint = '/api/native-push';

export async function registerNativePush(
  owner: string,
  enabled: boolean,
  current: () => boolean,
  devicePushToken?: Notifications.DevicePushToken,
) {
  if (!current() || (Platform.OS !== 'ios' && Platform.OS !== 'android')) return;
  const client = getApi();
  if (!enabled) return client.del(endpoint);
  await ensureReminderChannel();
  let permission = await notificationPermission();
  if (!current()) return;
  if (permission === 'notDetermined' && !devicePushToken) {
    permission = await requestNotificationPermission({
      ios: { allowAlert: true, allowSound: true, allowBadge: true },
    });
  }
  if (!current()) return;
  if (permission === 'denied' || permission === 'notDetermined') return client.del(endpoint);
  const projectId = Constants.easConfig?.projectId ?? Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) throw new Error('Expo project ID missing');
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId, devicePushToken });
  if (current()) await client.post(endpoint, { owner, platform: Platform.OS, token });
}

export function useNativePush(owner: string | undefined, enabled: boolean | undefined) {
  useEffect(() => {
    if (!owner || enabled === undefined || Platform.OS === 'web') return;
    let disposed = false;
    let running = false;
    let pending: Notifications.DevicePushToken | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = 30000;
    const refresh = async (token?: Notifications.DevicePushToken) => {
      if (disposed) return;
      if (running) {
        if (token) pending = token;
        return;
      }
      running = true;
      clearTimeout(retry);
      try {
        await registerNativePush(owner, enabled, () => !disposed, token);
        delay = 30000;
      } catch {
        if (!disposed) {
          retry = setTimeout(() => void refresh(), delay);
          delay = Math.min(delay * 2, 900000);
        }
      } finally {
        running = false;
        if (pending) {
          const next = pending;
          pending = undefined;
          void refresh(next);
        }
      }
    };
    const changed = Notifications.addPushTokenListener((token) => void refresh(token));
    const state = AppState.addEventListener('change', (next) => {
      if (next === 'active') void refresh();
    });
    void refresh();
    return () => {
      disposed = true;
      clearTimeout(retry);
      changed.remove();
      state.remove();
    };
  }, [owner, enabled]);

  useEffect(() => {
    if (!owner || Platform.OS === 'web') return;
    let disposed = false;
    let last: string | undefined;
    const open = (response: Notifications.NotificationResponse | null) => {
      if (disposed || !response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER)
        return;
      const request = response.notification.request;
      const kind = request.content.data?.nexdoRemote;
      if ((kind !== 'shopping' && kind !== 'notification') || request.identifier === last) return;
      last = request.identifier;
      router.push(kind === 'shopping' ? '/wellness/shopping' : '/(tabs)/(tasks)/tasks');
      Notifications.clearLastNotificationResponse();
    };
    const taps = Notifications.addNotificationResponseReceivedListener(open);
    void Notifications.getLastNotificationResponseAsync()
      .then(open)
      .catch(() => undefined);
    return () => {
      disposed = true;
      taps.remove();
    };
  }, [owner]);
}
