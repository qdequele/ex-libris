import {
  DeleteHouseholdResultSchema,
  LeaveHouseholdResultSchema,
  MyFriendsSchema,
  ReadingStatsSchema,
  RemoveMemberResultSchema,
  TransferOwnershipResultSchema,
  type DeleteHouseholdResult,
  type Friend,
  type LeaveHouseholdResult,
  type ReadingStats,
} from '@exlibris/shared';
import { z } from 'zod';

import { callRpc, db } from './rpc';
import { supabase } from './supabase';

/**
 * Libraries ("bibliothèques", `households` in the code) and their members: switching, creating,
 * leaving, removing a member, handing over and deleting (Phase 3 RPCs).
 */

export async function setActiveHousehold(householdId: string): Promise<void> {
  const { error } = await supabase.rpc('set_active_household', { p_household_id: householdId });
  if (error) throw error;
}

/** Creates a library owned by the caller and makes it the active one. */
export async function createHousehold(name: string): Promise<string> {
  const { data, error } = await supabase.rpc('create_household', { p_name: name.trim() });
  if (error) throw error;
  await setActiveHousehold(data.id);
  return data.id;
}

/** Copies of each library (one `head` count per library: a handful at most). */
export async function countCopiesByHousehold(
  householdIds: readonly string[],
): Promise<Record<string, number>> {
  const entries = await Promise.all(
    householdIds.map(async (id) => {
      const { count, error } = await supabase
        .from('copies')
        .select('id', { count: 'exact', head: true })
        .eq('household_id', id);
      if (error) throw error;
      return [id, count ?? 0] as const;
    }),
  );
  return Object.fromEntries(entries);
}

export function leaveHousehold(householdId: string): Promise<LeaveHouseholdResult> {
  return callRpc('leave_household', { p_household_id: householdId }, LeaveHouseholdResultSchema);
}

export function deleteHousehold(householdId: string): Promise<DeleteHouseholdResult> {
  return callRpc('delete_household', { p_household_id: householdId }, DeleteHouseholdResultSchema);
}

export async function removeHouseholdMember(memberId: string): Promise<void> {
  await callRpc('remove_household_member', { p_member_id: memberId }, RemoveMemberResultSchema);
}

/** The caller hands the library over to `memberId` and becomes a plain member. */
export async function transferOwnership(householdId: string, memberId: string): Promise<void> {
  await callRpc(
    'transfer_household_ownership',
    { p_household_id: householdId, p_member_id: memberId },
    TransferOwnershipResultSchema,
  );
}

export function fetchReadingStats(
  householdId: string,
  signal?: AbortSignal,
): Promise<ReadingStats> {
  return callRpc(
    'library_reading_stats',
    { p_household_id: householdId },
    ReadingStatsSchema,
    signal,
  );
}

export type LibraryTotals = {
  copies: number;
  lentOut: number;
};

const CountRowsSchema = z.array(z.object({ status: z.string() }));

/** Copies of the library and how many are lent out (for the Lectures screen). */
export async function fetchLibraryTotals(
  householdId: string,
  signal?: AbortSignal,
): Promise<LibraryTotals> {
  let request = db.from('copies').select('status').eq('household_id', householdId).limit(10000);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  const rows = CountRowsSchema.parse(data);
  return {
    copies: rows.filter((row) => row.status !== 'given_away').length,
    lentOut: rows.filter((row) => row.status === 'lent_out').length,
  };
}

export function fetchFriends(signal?: AbortSignal): Promise<Friend[]> {
  return callRpc('my_friends', {}, MyFriendsSchema, signal);
}
