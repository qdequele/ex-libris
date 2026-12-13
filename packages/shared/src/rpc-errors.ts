/**
 * Errors raised by the Postgres RPCs. PostgREST answers with the HTTP status mapped from the
 * SQLSTATE and the body `{ code, message, details, hint }`; supabase-js puts that body in `error`.
 * `message` is one of the identifiers below, `code` the SQLSTATE.
 *
 * - `42501` → 403, `22023` → 400, `25006` → 405 (read-only transaction: a GET of an RPC that
 *   must write).
 * - `PTxyz` → HTTP xyz (PostgREST convention): `PT404`, `PT409`, `PT410`, `PT429`.
 * - Phase 1 RPCs (`rename_household_member`, `delete_managed_profile`, `add_copy`) still raise
 *   `P0002` (`member_not_found`, `custom_book_not_found`), which PostgREST turns into a 500: treat
 *   `P0002` like `PT404`.
 */
export const RPC_ERROR_STATUS = {
  // 403
  not_authenticated: 403,
  not_a_household_member: 403,
  not_allowed: 403,
  not_household_owner: 403,
  // 400
  invalid_recipient: 400,
  invalid_loan_type: 400,
  invalid_due_date: 400,
  invalid_note: 400,
  not_a_friend: 400,
  own_invite: 400,
  cannot_remove_self: 400,
  invalid_push_token: 400,
  invalid_platform: 400,
  invalid_library_visibility: 400,
  // Phase 4
  invalid_query: 400,
  invalid_visibility: 400,
  invalid_work_key: 400,
  invalid_rating: 400,
  invalid_comment: 400,
  empty_review: 400,
  own_copy: 400,
  // Reading lists
  invalid_reading_list_items: 400,
  invalid_work_keys: 400,
  invalid_status: 400,
  // 404
  household_not_found: 404,
  member_not_found: 404,
  invite_not_found: 404,
  loan_not_found: 404,
  copy_not_found: 404,
  user_not_found: 404,
  friend_request_not_found: 404,
  reading_list_not_found: 404,
  // 409
  owner_must_transfer: 409,
  copy_not_available: 409,
  invalid_loan_state: 409,
  invite_already_used: 409,
  // 410
  invite_expired: 410,
  invite_revoked: 410,
  // 405
  read_only_transaction: 405,
  // 429
  too_many_attempts: 429,
  /** A member declined my request for this copy less than 7 days ago (`request_loan`). */
  request_cooldown: 429,
  too_many_reading_lists: 429,
  too_many_reading_list_items: 429,
} as const;

export type RpcErrorMessage = keyof typeof RPC_ERROR_STATUS;

/** The `message` of an RPC error when it is one of the identifiers above. */
export function rpcErrorMessage(error: unknown): RpcErrorMessage | null {
  if (typeof error !== 'object' || error === null || !('message' in error)) return null;
  const message = (error as { message: unknown }).message;
  return typeof message === 'string' && message in RPC_ERROR_STATUS
    ? (message as RpcErrorMessage)
    : null;
}
