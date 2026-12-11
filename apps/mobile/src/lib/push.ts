import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { registerPushToken } from './notifications';

/**
 * Push notifications, asked for after the first loan or invitation, never at launch. Every
 * failure is silent: the in-app list (the bell) carries the same notifications.
 *
 * Expo Go has no remote push (and no EAS project id here): the request is skipped there.
 */
let attempted = false;

type NotificationsModule = typeof import('expo-notifications');

function loadNotifications(): NotificationsModule | null {
  try {
    // Required lazily: importing the module at startup is what makes Expo Go warn.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('expo-notifications') as NotificationsModule;
  } catch {
    return null;
  }
}

function projectId(): string | null {
  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const id = extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  return typeof id === 'string' && id !== '' ? id : null;
}

export async function ensurePushRegistration(): Promise<void> {
  if (attempted) return;
  attempted = true;
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) return;
  const id = projectId();
  if (!id) return;
  try {
    const Notifications = loadNotifications();
    if (!Notifications) return;
    const current = await Notifications.getPermissionsAsync();
    const status = current.granted
      ? current.status
      : (await Notifications.requestPermissionsAsync()).status;
    if (status !== 'granted') return;
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId: id });
    await registerPushToken(data, Platform.OS);
  } catch (error) {
    console.info('Push notifications unavailable', error);
  }
}
