import {
  notificationText,
  NotificationTypeSchema,
  NotifyRequestSchema,
  type NotifyResponse,
} from '@exlibris/shared';
import { z } from 'zod';
import { unauthorized, upstreamError } from '../_shared/errors.ts';
import { json, readBody, type Handler } from '../_shared/http.ts';
import { rpc, type SupabaseConfig } from '../_shared/supabase.ts';

export const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
/** Expo accepts at most 100 messages per request. */
export const EXPO_BATCH_SIZE = 100;

export interface NotifyDeps {
  /** Needs `serviceRoleKey`: claims every user's notifications. */
  supabase: SupabaseConfig;
  /** `SYNC_LIBRARY_SECRET`: the database sends it as `x-sync-secret`, as for sync-library. */
  syncSecret: string;
  /** Optional `EXPO_ACCESS_TOKEN` (push security enabled on the Expo project). */
  expoAccessToken?: string;
  fetch: typeof fetch;
  /** Rounds of claim + push in one call (default 5, i.e. up to 500 notifications). */
  maxRounds?: number;
}

const ClaimedSchema = z.array(
  z.object({
    id: z.guid(),
    user_id: z.guid(),
    type: NotificationTypeSchema,
    payload: z.record(z.string(), z.unknown()),
    attempts: z.number().int(),
    tokens: z.array(z.string()),
  }),
);
type Claimed = z.infer<typeof ClaimedSchema>[number];

// https://docs.expo.dev/push-notifications/sending-notifications/#push-tickets
const TicketSchema = z.union([
  z.object({ status: z.literal('ok'), id: z.string().optional() }),
  z.object({
    status: z.literal('error'),
    message: z.string().optional(),
    details: z.object({ error: z.string().optional() }).passthrough().optional(),
  }),
]);
const SendResponseSchema = z.object({ data: z.array(TicketSchema) });

interface Message {
  notificationId: string;
  to: string;
}

function sameSecret(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const x = encoder.encode(a);
  const y = encoder.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** The Expo message of one notification on one device. */
export function expoMessage(notification: Claimed, to: string) {
  const { title, body } = notificationText(notification.type, notification.payload);
  return {
    to,
    title,
    body,
    sound: 'default',
    data: { notificationId: notification.id, type: notification.type, ...notification.payload },
  };
}

/**
 * POST /functions/v1/notify — service only (`x-sync-secret`), woken by the database when
 * notifications are inserted and every minute by pg_cron while some are pending. Claims pending
 * notifications, sends one Expo message per device, then reports per notification: `sent` when
 * at least one device accepted it, `failed` when every device refused it, retried when Expo could
 * not be reached (or rate limited). Tokens Expo answers `DeviceNotRegistered` for are deleted.
 * Push receipts (delivery by Apple / Google) are not polled.
 */
export function createNotifyHandler(deps: NotifyDeps): Handler {
  return async (request) => {
    const secret = request.headers.get('x-sync-secret');
    if (secret === null || !sameSecret(secret, deps.syncSecret)) {
      throw unauthorized('Missing or invalid secret');
    }
    await readBody(request, NotifyRequestSchema);

    const totals: NotifyResponse = { sent: 0, failed: 0, retried: 0, invalidTokens: 0 };
    for (let round = 0; round < (deps.maxRounds ?? 5); round++) {
      const parsed = ClaimedSchema.safeParse(
        await rpc(deps.supabase, 'notify_claim', { p_limit: EXPO_BATCH_SIZE }, 'service_role'),
      );
      if (!parsed.success) throw upstreamError('Unexpected answer of notify_claim');
      const claimed = parsed.data;
      if (claimed.length === 0) break;

      const result = await pushAll(deps, claimed);
      await rpc(
        deps.supabase,
        'notify_ack',
        {
          p_sent: result.sent,
          p_failed: result.failed,
          p_retry: result.retry,
          p_invalid_tokens: result.invalidTokens,
        },
        'service_role',
      );
      totals.sent += result.sent.length;
      totals.failed += result.failed.length;
      totals.retried += result.retry.length;
      totals.invalidTokens += result.invalidTokens.length;
      // Expo unreachable: stop, pg_cron retries in a minute.
      if (result.retry.length > 0 || claimed.length < EXPO_BATCH_SIZE) break;
    }
    return json(totals);
  };
}

async function pushAll(deps: NotifyDeps, claimed: Claimed[]) {
  const byId = new Map(claimed.map((n) => [n.id, n]));
  const messages: Message[] = claimed.flatMap((n) =>
    n.tokens.map((to) => ({ notificationId: n.id, to })),
  );
  const accepted = new Set<string>();
  const unreachable = new Set<string>();
  const invalidTokens = new Set<string>();

  for (let i = 0; i < messages.length; i += EXPO_BATCH_SIZE) {
    const batch = messages.slice(i, i + EXPO_BATCH_SIZE);
    const tickets = await send(
      deps,
      batch.map((m) => expoMessage(byId.get(m.notificationId)!, m.to)),
    );
    batch.forEach((message, index) => {
      const ticket = tickets?.[index];
      if (!ticket) {
        unreachable.add(message.notificationId);
      } else if (ticket.status === 'ok') {
        accepted.add(message.notificationId);
      } else if (ticket.details?.error === 'DeviceNotRegistered') {
        invalidTokens.add(message.to);
      }
    });
  }

  const sent: string[] = [];
  const failed: string[] = [];
  const retry: string[] = [];
  for (const n of claimed) {
    if (accepted.has(n.id)) sent.push(n.id);
    else if (unreachable.has(n.id)) retry.push(n.id);
    else failed.push(n.id);
  }
  return { sent, failed, retry, invalidTokens: [...invalidTokens] };
}

/** The tickets of a batch, in order; null when Expo could not be reached or answered an error. */
async function send(deps: NotifyDeps, messages: ReturnType<typeof expoMessage>[]) {
  try {
    const response = await deps.fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(deps.expoAccessToken ? { Authorization: `Bearer ${deps.expoAccessToken}` } : {}),
      },
      body: JSON.stringify(messages),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      console.error(`[notify] Expo push answered ${response.status}`);
      return null;
    }
    const parsed = SendResponseSchema.safeParse(await response.json());
    if (!parsed.success || parsed.data.data.length !== messages.length) {
      console.error('[notify] unexpected Expo push answer');
      return null;
    }
    return parsed.data.data;
  } catch (error) {
    console.error(`[notify] Expo push failed: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}
