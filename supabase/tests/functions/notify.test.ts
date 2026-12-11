import { NotifyResponseSchema } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { serveFunction } from '../../functions/_shared/http.ts';
import { createNotifyHandler, EXPO_PUSH_URL } from '../../functions/notify/handler.ts';
import { jsonResponse, mockFetch, type Route } from './mock-fetch.ts';

const SECRET = 'sync-secret';
const FRED = '11111111-1111-4111-8111-111111111111';
const LEA = '22222222-2222-4222-8222-222222222222';
const N1 = 'a1111111-1111-4111-8111-111111111111';
const N2 = 'a2222222-2222-4222-8222-222222222222';

const claimed = [
  {
    id: N1,
    user_id: FRED,
    type: 'loan_received',
    payload: { loan_id: N2, loan_type: 'gift', from_name: 'Léa', book_title: 'Germinal' },
    created_at: '2026-12-11T10:00:00+00:00',
    attempts: 1,
    tokens: ['ExponentPushToken[fred-phone]', 'ExponentPushToken[fred-old-ipad]'],
  },
  {
    id: N2,
    user_id: LEA,
    type: 'loan_returned',
    payload: { loan_id: N1, by_name: 'Fred', book_title: 'Nana' },
    created_at: '2026-12-11T10:00:01+00:00',
    attempts: 1,
    tokens: ['ExponentPushToken[lea-phone]'],
  },
];

function setup(
  expo: Route['respond'],
  claims: unknown[][] = [claimed, []],
  options: { now?: () => number; timeBudgetMs?: number } = {},
) {
  let round = 0;
  const mock = mockFetch([
    {
      method: 'POST',
      url: /\/rest\/v1\/rpc\/notify_claim$/,
      respond: () => jsonResponse(claims[round++] ?? []),
    },
    { method: 'POST', url: /\/rest\/v1\/rpc\/notify_ack$/, respond: () => jsonResponse(null) },
    { method: 'POST', url: new RegExp(`^${EXPO_PUSH_URL.replace(/[.]/g, '\\.')}$`), respond: expo },
  ]);
  const serve = serveFunction(
    'notify',
    createNotifyHandler({
      supabase: {
        url: 'http://kong:8000',
        anonKey: 'anon',
        serviceRoleKey: 'service',
        fetch: mock.fetch,
      },
      syncSecret: SECRET,
      expoAccessToken: 'expo-token',
      fetch: mock.fetch,
      ...options,
    }),
  );
  return { serve, mock };
}

const post = (secret?: string) =>
  new Request('http://localhost/notify', {
    method: 'POST',
    headers: secret ? { 'x-sync-secret': secret } : {},
    body: JSON.stringify({ source: 'trigger' }),
  });

describe('notify', () => {
  it('pushes one message per device and acknowledges the results', async () => {
    const { serve, mock } = setup(() =>
      jsonResponse({
        data: [
          { status: 'ok', id: 'ticket-1' },
          {
            status: 'error',
            message: 'not registered',
            details: { error: 'DeviceNotRegistered' },
          },
          { status: 'error', message: 'too big', details: { error: 'MessageTooBig' } },
        ],
      }),
    );
    const response = await serve(post(SECRET));
    expect(response.status).toBe(200);
    expect(NotifyResponseSchema.parse(await response.json())).toEqual({
      sent: 1,
      failed: 1,
      retried: 0,
      invalidTokens: 1,
    });

    const push = mock.calls.find((call) => call.url === EXPO_PUSH_URL)!;
    expect(push.headers.get('Authorization')).toBe('Bearer expo-token');
    expect(push.body).toEqual([
      {
        to: 'ExponentPushToken[fred-phone]',
        title: 'Un livre pour toi',
        body: "Léa t'offre « Germinal ».",
        sound: 'default',
        data: { notificationId: N1, type: 'loan_received', ...claimed[0]!.payload },
      },
      expect.objectContaining({ to: 'ExponentPushToken[fred-old-ipad]' }),
      expect.objectContaining({
        to: 'ExponentPushToken[lea-phone]',
        title: 'Livre rendu',
        body: '« Nana » est marqué comme rendu par Fred.',
      }),
    ]);

    const ack = mock.calls.find((call) => call.url.endsWith('/notify_ack'))!;
    expect(ack.headers.get('Authorization')).toBe('Bearer service');
    expect(ack.body).toEqual({
      p_sent: [N1],
      p_failed: [N2],
      p_retry: [],
      p_invalid_tokens: ['ExponentPushToken[fred-old-ipad]'],
      p_release: [],
    });
  });

  it('leaves the notifications pending when Expo cannot be reached', async () => {
    const { serve, mock } = setup(() => jsonResponse({ errors: [{ code: 'RATE_LIMIT' }] }, 429));
    const body = NotifyResponseSchema.parse(await (await serve(post(SECRET))).json());
    expect(body).toEqual({ sent: 0, failed: 0, retried: 2, invalidTokens: 0 });
    const ack = mock.calls.find((call) => call.url.endsWith('/notify_ack'))!;
    expect(ack.body).toMatchObject({ p_retry: [N1, N2], p_sent: [] });
    // One round only: pg_cron retries later.
    expect(mock.calls.filter((call) => call.url.endsWith('/notify_claim'))).toHaveLength(1);
  });

  it('acknowledges each Expo request as soon as it is answered', async () => {
    // 11 notifications of 10 devices: two requests (100 + 10 messages), a notification whole.
    const many = Array.from({ length: 11 }, (_, i) => ({
      ...claimed[1]!,
      id: `b${String(i).padStart(7, '0')}-1111-4111-8111-111111111111`,
      tokens: Array.from({ length: 10 }, (_, t) => `ExponentPushToken[d${i}-${t}]`),
    }));
    let request = 0;
    const { serve, mock } = setup(
      (call) => {
        request += 1;
        const count = (call.body as unknown[]).length;
        return request === 1
          ? jsonResponse({ data: Array.from({ length: count }, () => ({ status: 'ok' })) })
          : jsonResponse({ errors: [{ code: 'RATE_LIMIT' }] }, 429);
      },
      [many, []],
    );
    const body = NotifyResponseSchema.parse(await (await serve(post(SECRET))).json());
    expect(body).toEqual({ sent: 10, failed: 0, retried: 1, invalidTokens: 0 });
    const pushes = mock.calls.filter((call) => call.url === EXPO_PUSH_URL);
    expect(pushes.map((call) => (call.body as unknown[]).length)).toEqual([100, 10]);
    const acks = mock.calls.filter((call) => call.url.endsWith('/notify_ack'));
    expect(acks.map((call) => call.body)).toEqual([
      expect.objectContaining({ p_sent: many.slice(0, 10).map((n) => n.id), p_retry: [] }),
      expect.objectContaining({ p_sent: [], p_retry: [many[10]!.id] }),
    ]);
  });

  it('retries transient ticket errors', async () => {
    const { serve, mock } = setup(
      () =>
        jsonResponse({
          data: [
            { status: 'error', details: { error: 'MessageRateExceeded' } },
            { status: 'error', details: { error: 'InvalidCredentials' } },
            { status: 'error', details: { error: 'MessageTooBig' } },
          ],
        }),
      [claimed, []],
    );
    const body = NotifyResponseSchema.parse(await (await serve(post(SECRET))).json());
    expect(body).toEqual({ sent: 0, failed: 1, retried: 1, invalidTokens: 0 });
    const ack = mock.calls.find((call) => call.url.endsWith('/notify_ack'))!;
    expect(ack.body).toMatchObject({ p_retry: [N1], p_failed: [N2] });
  });

  it('acknowledges a malformed row as failed without blocking the others', async () => {
    const bad = { id: 'a3333333-3333-4333-8333-333333333333', type: 'unknown_type', tokens: [] };
    const { serve, mock } = setup(
      () => jsonResponse({ data: [{ status: 'ok' }, { status: 'ok' }, { status: 'ok' }] }),
      [[claimed[0], bad, claimed[1]], []],
    );
    const body = NotifyResponseSchema.parse(await (await serve(post(SECRET))).json());
    expect(body).toEqual({ sent: 2, failed: 1, retried: 0, invalidTokens: 0 });
    const acks = mock.calls.filter((call) => call.url.endsWith('/notify_ack'));
    expect(acks[0]!.body).toMatchObject({ p_failed: [bad.id], p_sent: [] });
    expect(acks[1]!.body).toMatchObject({ p_sent: [N1, N2] });
  });

  it('releases what is left when its time budget is spent', async () => {
    const many = Array.from({ length: 2 }, (_, i) => ({
      ...claimed[1]!,
      id: `c${String(i).padStart(7, '0')}-1111-4111-8111-111111111111`,
      tokens: Array.from({ length: 60 }, (_, t) => `ExponentPushToken[e${i}-${t}]`),
    }));
    let clock = 0;
    const { serve, mock } = setup(
      (call) => {
        clock += 1_000; // each Expo request takes a second
        const count = (call.body as unknown[]).length;
        return jsonResponse({ data: Array.from({ length: count }, () => ({ status: 'ok' })) });
      },
      [many, []],
      { now: () => clock, timeBudgetMs: 500 },
    );
    const body = NotifyResponseSchema.parse(await (await serve(post(SECRET))).json());
    expect(body).toEqual({ sent: 1, failed: 0, retried: 0, invalidTokens: 0 });
    expect(mock.calls.filter((call) => call.url === EXPO_PUSH_URL)).toHaveLength(1);
    const acks = mock.calls.filter((call) => call.url.endsWith('/notify_ack'));
    expect(acks.at(-1)!.body).toMatchObject({ p_release: [many[1]!.id] });
    expect(mock.calls.filter((call) => call.url.endsWith('/notify_claim'))).toHaveLength(1);
  });

  it('does nothing when no notification is pending', async () => {
    const { serve, mock } = setup(() => jsonResponse({ data: [] }), [[]]);
    const body = NotifyResponseSchema.parse(await (await serve(post(SECRET))).json());
    expect(body).toEqual({ sent: 0, failed: 0, retried: 0, invalidTokens: 0 });
    expect(mock.calls.some((call) => call.url === EXPO_PUSH_URL)).toBe(false);
  });

  it('is service only', async () => {
    const { serve, mock } = setup(() => jsonResponse({ data: [] }));
    expect((await serve(post())).status).toBe(401);
    expect((await serve(post('wrong'))).status).toBe(401);
    expect(mock.calls).toHaveLength(0);
  });
});
