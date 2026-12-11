import { rpcErrorMessage } from '@exlibris/shared';

import { strings } from '@/strings';

import { appErrorKind } from './errors';

/** A French message for any error thrown by Supabase, an Edge Function or the network. */
export function errorMessage(error: unknown): string {
  const rpc = rpcErrorMessage(error);
  const known = rpc ? strings.errors.rpc[rpc] : undefined;
  if (known) return known;
  switch (appErrorKind(error)) {
    case 'network':
      return strings.errors.network;
    case 'not_allowed':
      return strings.errors.notAllowed;
    case 'not_found':
      return strings.errors.notFound;
    case 'invalid':
      return strings.errors.invalid;
    case 'too_soon':
      return strings.errors.tooSoon;
    case 'unknown':
      return strings.errors.unknown;
  }
}
