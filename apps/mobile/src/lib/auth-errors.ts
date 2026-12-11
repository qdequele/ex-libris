import { strings } from '@/strings';

import { appErrorKind } from './errors';

function field(error: unknown, name: string): unknown {
  return typeof error === 'object' && error !== null
    ? (error as Record<string, unknown>)[name]
    : undefined;
}

/** A French message for a Supabase Auth error (OTP request or verification). */
export function authErrorMessage(error: unknown, step: 'request' | 'verify'): string {
  const status = field(error, 'status');
  const code = field(error, 'code');
  if (
    status === 429 ||
    code === 'over_email_send_rate_limit' ||
    code === 'over_request_rate_limit'
  ) {
    return strings.auth.tooManyRequests;
  }
  if (appErrorKind(error) === 'network') return strings.errors.network;
  if (step === 'verify' && (code === 'otp_expired' || status === 403 || status === 400)) {
    return strings.auth.codeInvalid;
  }
  if (step === 'request' && code === 'validation_failed') return strings.auth.emailInvalid;
  return strings.errors.unknown;
}
