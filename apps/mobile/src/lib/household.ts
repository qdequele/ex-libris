import { MyContextSchema, type LibraryVisibility, type MyContext } from '@exlibris/shared';
import { z } from 'zod';

import { supabase } from './supabase';

/**
 * `get_my_context` plus `onboarded_at` of the caller's profile, which the shared
 * `ProfileSchema` does not declare (and so strips): it is read from the raw payload.
 */
export type MyContextWithOnboarding = MyContext & { onboardedAt: string | null };

const OnboardedSchema = z.object({
  profile: z.object({ onboarded_at: z.string().nullable().optional() }).nullable(),
});

export async function fetchMyContext(signal?: AbortSignal): Promise<MyContextWithOnboarding> {
  let request = supabase.rpc('get_my_context');
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  const context = MyContextSchema.parse(data);
  const onboarded = OnboardedSchema.safeParse(data);
  const onboardedAt = onboarded.success ? (onboarded.data.profile?.onboarded_at ?? null) : null;
  return { ...context, onboardedAt };
}

export async function updateMyProfile(changes: {
  displayName?: string;
  libraryVisibility?: LibraryVisibility;
  /** Marks the onboarding as done (`profiles.onboarded_at`). */
  onboarded?: boolean;
}): Promise<void> {
  const { error } = await supabase.rpc('update_my_profile', {
    p_display_name: changes.displayName,
    p_library_visibility: changes.libraryVisibility,
    p_onboarded: changes.onboarded,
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
