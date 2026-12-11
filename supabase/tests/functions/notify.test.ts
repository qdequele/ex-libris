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

function setup(expo: Route['respond'], claims: unknown[][] = [claimed, []]) {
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
        title: 'Un livre pour vous',
        body: 'Léa vous offre « Germinal ».',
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
