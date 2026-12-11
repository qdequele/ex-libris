import { z } from 'zod';
import { LibraryVisibilitySchema } from './library.ts';

/** Postgres `timestamptz` as returned by PostgREST and `to_jsonb` (ISO 8601 with offset). */
const Timestamp = z.string().min(1);

export const ProfileSchema = z.object({
  id: z.uuid(),
  display_name: z.string(),
  avatar_url: z.string().nullable(),
  library_visibility: LibraryVisibilitySchema,
  active_household_id: z.uuid().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
  /** Set when the onboarding is done (`update_my_profile(p_onboarded => true)`). */
  onboarded_at: Timestamp.nullable().optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

export const MEMBER_ROLES = ['owner', 'member'] as const;
export const MemberRoleSchema = z.enum(MEMBER_ROLES);
export type MemberRole = z.infer<typeof MemberRoleSchema>;

/**
 * A profile of a household: a user (`user_id` set) or a managed profile without an account
 * (`is_managed`, `user_id` null). Reading statuses and reviews belong to a member.
 */
export const HouseholdMemberSchema = z.object({
  id: z.uuid(),
  household_id: z.uuid(),
  user_id: z.uuid().nullable(),
  display_name: z.string(),
  role: MemberRoleSchema,
  is_managed: z.boolean(),
  created_at: Timestamp,
});
export type HouseholdMember = z.infer<typeof HouseholdMemberSchema>;

/** Result of the `get_my_context()` RPC: everything the app needs at start-up. */
export const MyContextSchema = z.object({
  profile: ProfileSchema.nullable(),
  households: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      created_by: z.uuid().nullable(),
      created_at: Timestamp,
      /** The caller's role in this household. */
      role: MemberRoleSchema,
      /** The caller's own member id in this household. */
      my_member_id: z.uuid(),
      /** Users first, then managed profiles, by creation date. */
      members: z.array(HouseholdMemberSchema),
    }),
  ),
});
export type MyContext = z.infer<typeof MyContextSchema>;

// ---------------------------------------------------------------------------------------------
// Phase 3: shared libraries ("bibliothèques"), several per person
// ---------------------------------------------------------------------------------------------

/**
 * `leave_household(p_household_id)`. The last member with an account leaving deletes the library
 * (copies, managed profiles). `active_household_id`: the caller's active library afterwards
 * (another of their libraries, or a new default one when they had no other).
 */
export const LeaveHouseholdResultSchema = z.object({
  household_id: z.guid(),
  household_deleted: z.boolean(),
  active_household_id: z.guid(),
});
export type LeaveHouseholdResult = z.infer<typeof LeaveHouseholdResultSchema>;

/** `delete_household(p_household_id)` (owner). */
export const DeleteHouseholdResultSchema = z.object({
  household_id: z.guid(),
  active_household_id: z.guid(),
});
export type DeleteHouseholdResult = z.infer<typeof DeleteHouseholdResultSchema>;

/** `remove_household_member(p_member_id)` (owner). */
export const RemoveMemberResultSchema = z.object({
  member_id: z.guid(),
  household_id: z.guid(),
});
export type RemoveMemberResult = z.infer<typeof RemoveMemberResultSchema>;

/** `transfer_household_ownership(p_household_id, p_member_id)`: the caller becomes a member. */
export const TransferOwnershipResultSchema = z.object({
  household_id: z.guid(),
  owner_member_id: z.guid(),
  previous_owner_member_id: z.guid(),
});
export type TransferOwnershipResult = z.infer<typeof TransferOwnershipResultSchema>;

/**
 * `library_reading_stats(p_household_id?)`: per member (account or managed) of a library, how
 * many of its works (`works_count`: distinct works of the copies not given away) they have read,
 * are reading, want to read, and `read_percent` = read / works_count × 100 (one decimal; 0 for
 * an empty library). Members by role (owner first), then accounts before managed profiles.
 */
export const ReadingStatsSchema = z.object({
  household_id: z.guid(),
  works_count: z.number().int().nonnegative(),
  members: z.array(
    z.object({
      member_id: z.guid(),
      user_id: z.guid().nullable(),
      display_name: z.string(),
      is_managed: z.boolean(),
      role: MemberRoleSchema,
      read_count: z.number().int().nonnegative(),
      reading_count: z.number().int().nonnegative(),
      to_read_count: z.number().int().nonnegative(),
      read_percent: z.number().min(0).max(100),
    }),
  ),
});
export type ReadingStats = z.infer<typeof ReadingStatsSchema>;

/** An entry of `my_friends()`, by name. */
export const FriendSchema = z.object({
  user_id: z.guid(),
  display_name: z.string(),
  avatar_url: z.string().nullable(),
  since: Timestamp,
});
export type Friend = z.infer<typeof FriendSchema>;
export const MyFriendsSchema = z.array(FriendSchema);
