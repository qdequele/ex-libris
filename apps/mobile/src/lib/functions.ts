import {
  FUNCTION_NAMES,
  FunctionErrorSchema,
  IsbnLookupResponseSchema,
  SearchTokenResponseSchema,
  SyncLibraryResponseSchema,
  type FunctionErrorCode,
  type IsbnLookupResponse,
  type SearchTokenResponse,
  type SyncLibraryResponse,
} from '@exlibris/shared';
import {
  FunctionsFetchError,
  FunctionsHttpError,
  FunctionsRelayError,
} from '@supabase/supabase-js';
import type { z } from 'zod';

import { supabase } from './supabase';

/** A failed Edge Function call. `status` is 0 when the function could not be reached. */
export class FunctionCallError extends Error {
  constructor(
    readonly functionName: string,
    readonly status: number,
    readonly code: FunctionErrorCode | 'unreachable' | 'invalid_response',
    message: string,
  ) {
    super(message);
    this.name = 'FunctionCallError';
  }
}

const TIMEOUT_MS = 15_000;

/** Calls an Edge Function and validates its answer with `schema`. */
export async function invoke<S extends z.ZodType>(
  name: string,
  body: Record<string, unknown>,
  schema: S,
  signal?: AbortSignal,
  timeoutMs: number = TIMEOUT_MS,
): Promise<z.infer<S>> {
  const { data, error } = await supabase.functions.invoke<unknown>(name, {
    body,
    signal,
    timeout: timeoutMs,
  });

  if (error) {
    if (error instanceof FunctionsHttpError) {
      const response = error.context as Response;
      const parsed = FunctionErrorSchema.safeParse(await response.json().catch(() => null));
      throw new FunctionCallError(
        name,
        response.status,
        parsed.success ? parsed.data.error.code : 'internal',
        parsed.success ? parsed.data.error.message : `HTTP ${response.status}`,
      );
    }
    if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) {
      throw new FunctionCallError(name, 0, 'unreachable', error.message);
    }
    throw error;
  }

  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new FunctionCallError(name, 200, 'invalid_response', parsed.error.message);
  }
  return parsed.data;
}

export function fetchSearchToken(): Promise<SearchTokenResponse> {
  return invoke(FUNCTION_NAMES.searchToken, {}, SearchTokenResponseSchema);
}

export function lookupIsbn(isbn: string, signal?: AbortSignal): Promise<IsbnLookupResponse> {
  return invoke(FUNCTION_NAMES.isbnLookup, { isbn }, IsbnLookupResponseSchema, signal);
}

/** Pushes the pending library changes to Meilisearch and waits until they are searchable. */
export function syncLibrary(): Promise<SyncLibraryResponse> {
  return invoke(FUNCTION_NAMES.syncLibrary, { wait: true }, SyncLibraryResponseSchema);
}
