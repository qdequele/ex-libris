/**
 * Error classification for user-facing messages. Pure: no React Native or client import, the
 * errors are recognised by shape.
 */

export type AppErrorKind =
  'network' | 'not_allowed' | 'not_found' | 'invalid' | 'too_soon' | 'unknown';

const NETWORK_MESSAGE =
  /network request failed|failed to fetch|fetch failed|timed? ?out|load failed/i;

function field(error: unknown, name: string): unknown {
  return typeof error === 'object' && error !== null && name in error
    ? (error as Record<string, unknown>)[name]
    : undefined;
}

export function appErrorKind(error: unknown): AppErrorKind {
  const code = field(error, 'code');
  const message = field(error, 'message');
  const status = field(error, 'status');

  if (code === 'unreachable' || status === 0) return 'network';
  if (status === 429) return 'too_soon';
  if (typeof message === 'string' && NETWORK_MESSAGE.test(message)) return 'network';
  if (typeof code === 'string') {
    if (code === '42501') return 'not_allowed';
    if (code === 'P0002' || code === 'PT404' || code === 'PGRST116') return 'not_found';
    if (code === 'PT403') return 'not_allowed';
    // A limit or a waiting period (a request declined or withdrawn not long ago).
    if (code === 'PT429') return 'too_soon';
    // Invalid value (raised by the RPCs), check or not-null constraint, bad input.
    if (['22023', '22P02', '23502', '23514', 'invalid_request', 'invalid_isbn'].includes(code)) {
      return 'invalid';
    }
  }
  return 'unknown';
}

/** True for an `AbortError` raised because a newer request replaced this one. */
export function isAbortError(error: unknown): boolean {
  return field(error, 'name') === 'AbortError';
}
