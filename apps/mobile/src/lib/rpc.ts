import type { SupabaseClient } from '@supabase/supabase-js';
import type { z } from 'zod';

import { supabase } from './supabase';

/**
 * An untyped view of the client, for the Phase 3 RPCs and tables: the generated database types
 * (`database.types.ts`) predate them. Answers are validated with the shared zod schemas instead.
 */
export const db = supabase as unknown as SupabaseClient<any, 'public', 'public'>;

/** Calls an RPC and validates its answer. Errors are thrown as returned by PostgREST. */
export async function callRpc<S extends z.ZodType>(
  name: string,
  args: Record<string, unknown>,
  schema: S,
  signal?: AbortSignal,
): Promise<z.infer<S>> {
  let request = db.rpc(name, args);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  return schema.parse(data);
}

/** Calls an RPC whose answer the app does not need. */
export async function callRpcVoid(name: string, args: Record<string, unknown>): Promise<void> {
  const { error } = await db.rpc(name, args);
  if (error) throw error;
}
