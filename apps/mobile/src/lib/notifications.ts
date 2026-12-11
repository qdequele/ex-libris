import { NotificationSchema, PushPlatformSchema, type PushPlatform } from '@exlibris/shared';
import { z } from 'zod';

import { db } from './rpc';

/** In-app notifications (`public.notifications`, recipient only through RLS). */

const LIMIT = 100;

/**
 * A notification row. `type` stays a string: a type newer than the app is still listed, with a
 * generic line (`notificationLine`).
 */
export const AppNotificationSchema = NotificationSchema.extend({ type: z.string().min(1) });
export type AppNotification = z.infer<typeof AppNotificationSchema>;

/** Newest first. A malformed row is left out; an unknown type is kept. */
export async function fetchNotifications(signal?: AbortSignal): Promise<AppNotification[]> {
  let request = db
    .from('notifications')
    .select('id, user_id, type, payload, created_at, read_at, push_status')
    .order('created_at', { ascending: false })
    .limit(LIMIT);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  return z
    .array(z.unknown())
    .parse(data)
    .flatMap((row) => {
      const parsed = AppNotificationSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    });
}

/** Marks the given notifications read, or all of them without ids. */
export async function markNotificationsRead(ids?: readonly string[]): Promise<void> {
  const { error } = await db.rpc('mark_notifications_read', ids ? { p_ids: [...ids] } : {});
  if (error) throw error;
}

export async function registerPushToken(token: string, platform: PushPlatform): Promise<void> {
  const { error } = await db.rpc('register_push_token', {
    p_token: token,
    p_platform: PushPlatformSchema.parse(platform),
  });
  if (error) throw error;
}
