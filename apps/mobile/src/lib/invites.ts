import {
  AcceptInviteResultSchema,
  InvitePreviewSchema,
  InviteSchema,
  MyInvitesSchema,
  type AcceptInviteResult,
  type Invite,
  type InvitePreview,
  type MyInvite,
} from '@exlibris/shared';

import { callRpc, callRpcVoid } from './rpc';

/** Invitations: to a library, to be friends, or attached to a loan or a gift. */

export function createHouseholdInvite(householdId: string): Promise<Invite> {
  return callRpc('create_household_invite', { p_household_id: householdId }, InviteSchema);
}

export function createFriendInvite(): Promise<Invite> {
  return callRpc('create_friend_invite', {}, InviteSchema);
}

/** Token or normalised code (see `parseInviteInput`). */
export function previewInvite(tokenOrCode: string, signal?: AbortSignal): Promise<InvitePreview> {
  return callRpc('preview_invite', { p_token_or_code: tokenOrCode }, InvitePreviewSchema, signal);
}

/** A loan or gift goes into `householdId` (default: the active library). */
export function acceptInvite(
  tokenOrCode: string,
  householdId?: string,
): Promise<AcceptInviteResult> {
  return callRpc(
    'accept_invite',
    { p_token_or_code: tokenOrCode, ...(householdId ? { p_household_id: householdId } : {}) },
    AcceptInviteResultSchema,
  );
}

export function revokeInvite(inviteId: string): Promise<void> {
  return callRpcVoid('revoke_invite', { p_invite_id: inviteId });
}

/** Pending invitations created by the caller, newest first. */
export function fetchMyInvites(signal?: AbortSignal): Promise<MyInvite[]> {
  return callRpc('my_invites', {}, MyInvitesSchema, signal);
}
