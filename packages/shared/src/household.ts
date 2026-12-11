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
