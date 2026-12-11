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
  /** No new Expo request after this many milliseconds (default 40 s): the rest is released. */
  timeBudgetMs?: number;
  now?: () => number;
}

/** Notifications claimed per round. */
export const CLAIM_LIMIT = 100;

const ClaimedSchema = z.object({
  id: z.guid(),
  user_id: z.guid(),
  type: NotificationTypeSchema,
  payload: z.record(z.string(), z.unknown()),
  attempts: z.number().int(),
  tokens: z.array(z.string()),
});
type Claimed = z.infer<typeof ClaimedSchema>;
const RowIdSchema = z.object({ id: z.guid() });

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

/** Ticket errors worth another attempt later; any other error is final for that device. */
const RETRYABLE_TICKET_ERRORS = new Set(['MessageRateExceeded', 'InvalidCredentials']);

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
 * notifications (the claim counts an attempt; the database gives up after 5), sends one Expo
 * message per device in requests of at most 100 messages (a notification's devices stay in one
 * request) and acknowledges each request as soon as Expo answered it: `sent` when at least one
 * device accepted it, `failed` when every device refused it, retried when Expo could not be
 * reached or answered a transient error (rate limit, credentials). Tokens Expo answers
 * `DeviceNotRegistered` for are deleted. A malformed row is acknowledged as failed on its own.
 * The work of one call is bounded (rounds and time): what is left is released, not lost.
 * Push receipts (delivery by Apple / Google) are not polled.
 */
export function createNotifyHandler(deps: NotifyDeps): Handler {
  const now = deps.now ?? Date.now;
  return async (request) => {
    const secret = request.headers.get('x-sync-secret');
    if (secret === null || !sameSecret(secret, deps.syncSecret)) {
      throw unauthorized('Missing or invalid secret');
    }
    await readBody(request, NotifyRequestSchema);

    const deadline = now() + (deps.timeBudgetMs ?? 40_000);
    const totals: NotifyResponse = { sent: 0, failed: 0, retried: 0, invalidTokens: 0 };
    const ack = async (result: Partial<BatchResult> & { release?: string[] }) => {
      await rpc(
        deps.supabase,
        'notify_ack',
        {
          p_sent: result.sent ?? [],
          p_failed: result.failed ?? [],
          p_retry: result.retry ?? [],
          p_invalid_tokens: result.invalidTokens ?? [],
          p_release: result.release ?? [],
        },
        'service_role',
      );
      totals.sent += result.sent?.length ?? 0;
      totals.failed += result.failed?.length ?? 0;
      totals.retried += result.retry?.length ?? 0;
      totals.invalidTokens += result.invalidTokens?.length ?? 0;
    };

    for (let round = 0; round < (deps.maxRounds ?? 5) && now() < deadline; round++) {
      const rows: unknown = await rpc(
        deps.supabase,
        'notify_claim',
        { p_limit: CLAIM_LIMIT },
        'service_role',
      );
      if (!Array.isArray(rows)) throw upstreamError('Unexpected answer of notify_claim');
      if (rows.length === 0) break;

      const claimed: Claimed[] = [];
      const malformed: string[] = [];
      for (const row of rows) {
        const parsed = ClaimedSchema.safeParse(row);
        if (parsed.success) claimed.push(parsed.data);
        else {
          const id = RowIdSchema.safeParse(row);
          // Without an id the row cannot be acknowledged: its lease expires and the database
          // gives up after 5 claims.
          if (id.success) malformed.push(id.data.id);
          console.error('[notify] malformed notification row');
        }
      }
      if (malformed.length > 0) await ack({ failed: malformed });

      let stop = false;
      const release: string[] = [];
      for (const batch of batches(claimed)) {
        if (stop || now() >= deadline) {
          release.push(...batch.map((n) => n.id));
          continue;
        }
        const result = await pushBatch(deps, batch);
        await ack(result);
        // Expo unreachable or rate limited: stop, pg_cron retries in a minute.
        if (result.retry.length > 0) stop = true;
      }
      if (release.length > 0) await ack({ release });
      if (stop || release.length > 0 || rows.length < CLAIM_LIMIT) break;
    }
    return json(totals);
  };
}

interface BatchResult {
  sent: string[];
  failed: string[];
  retry: string[];
  invalidTokens: string[];
}

/** Groups notifications into Expo requests of at most 100 messages, a notification whole. */
export function batches(claimed: readonly Claimed[]): Claimed[][] {
  const result: Claimed[][] = [];
  let current: Claimed[] = [];
  let size = 0;
  for (const n of claimed) {
    const count = Math.min(n.tokens.length, EXPO_BATCH_SIZE);
    if (current.length > 0 && size + count > EXPO_BATCH_SIZE) {
      result.push(current);
      current = [];
      size = 0;
    }
    current.push(n);
    size += count;
  }
  if (current.length > 0) result.push(current);
  return result;
}

async function pushBatch(deps: NotifyDeps, batch: Claimed[]): Promise<BatchResult> {
  const messages: Message[] = batch.flatMap((n) =>
    n.tokens.slice(0, EXPO_BATCH_SIZE).map((to) => ({ notificationId: n.id, to })),
  );
  const byId = new Map(batch.map((n) => [n.id, n]));
  const accepted = new Set<string>();
  const unreachable = new Set<string>();
  const invalidTokens = new Set<string>();

  if (messages.length > 0) {
    const tickets = await send(
      deps,
      messages.map((m) => expoMessage(byId.get(m.notificationId)!, m.to)),
    );
    messages.forEach((message, index) => {
      const ticket = tickets?.[index];
      if (!ticket) {
        unreachable.add(message.notificationId);
      } else if (ticket.status === 'ok') {
        accepted.add(message.notificationId);
      } else if (ticket.details?.error === 'DeviceNotRegistered') {
        invalidTokens.add(message.to);
      } else if (RETRYABLE_TICKET_ERRORS.has(ticket.details?.error ?? '')) {
        unreachable.add(message.notificationId);
      }
    });
  }

  const sent: string[] = [];
  const failed: string[] = [];
  const retry: string[] = [];
  for (const n of batch) {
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
