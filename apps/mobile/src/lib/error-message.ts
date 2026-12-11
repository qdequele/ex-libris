import { strings } from '@/strings';

import { appErrorKind } from './errors';

/** A French message for any error thrown by Supabase, an Edge Function or the network. */
export function errorMessage(error: unknown): string {
  switch (appErrorKind(error)) {
    case 'network':
      return strings.errors.network;
    case 'not_allowed':
      return strings.errors.notAllowed;
    case 'not_found':
      return strings.errors.notFound;
    case 'invalid':
      return strings.errors.invalid;
    case 'unknown':
      return strings.errors.unknown;
  }
}
