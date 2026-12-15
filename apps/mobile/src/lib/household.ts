import { MyContextSchema, type LibraryVisibility, type MyContext } from '@exlibris/shared';
import { supabase } from './supabase';

/** Profile (with `onboarded_at`), libraries and members of the caller. */
export async function fetchMyContext(signal?: AbortSignal): Promise<MyContext> {
  let request = supabase.rpc('get_my_context');
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  return MyContextSchema.parse(data);
}

export async function updateMyProfile(changes: {
  displayName?: string;
  libraryVisibility?: LibraryVisibility;
  /** Marks the onboarding as done (`profiles.onboarded_at`). */
  onboarded?: boolean;
  /** Found by name in `search_people`. */
  discoverable?: boolean;
  /** Public URL of the profile photo; an empty string removes it (null would keep it). */
  avatarUrl?: string;
}): Promise<void> {
  const { error } = await supabase.rpc('update_my_profile', {
    p_display_name: changes.displayName,
    p_avatar_url: changes.avatarUrl,
    p_library_visibility: changes.libraryVisibility,
    p_onboarded: changes.onboarded,
    p_discoverable: changes.discoverable,
  });
  if (error) throw error;
}

export async function renameHousehold(householdId: string, name: string): Promise<void> {
  const { error } = await supabase
    .from('households')
    .update({ name: name.trim() })
    .eq('id', householdId)
    .select('id')
    .single();
  if (error) throw error;
}

export async function createManagedProfile(householdId: string, displayName: string) {
  const { data, error } = await supabase.rpc('create_managed_profile', {
    p_household_id: householdId,
    p_display_name: displayName.trim(),
  });
  if (error) throw error;
  return data;
}

export async function renameMember(memberId: string, displayName: string): Promise<void> {
  const { error } = await supabase.rpc('rename_household_member', {
    p_member_id: memberId,
    p_display_name: displayName.trim(),
  });
  if (error) throw error;
}

export async function deleteManagedProfile(memberId: string): Promise<void> {
  const { error } = await supabase.rpc('delete_managed_profile', { p_member_id: memberId });
  if (error) throw error;
}
