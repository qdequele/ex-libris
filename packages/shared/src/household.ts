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
  /**
   * Found by name in `search_people` (default true; `update_my_profile(p_discoverable)`). Optional
   * only for rows read before Phase 4.
   */
  discoverable: z.boolean().optional(),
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
      /**
       * What the friends of its members see (Phase 4, owner only:
       * `set_household_friends_visibility`). Optional only for answers before Phase 4.
       */
      friends_visibility: z.enum(['private', 'friends']).optional(),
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

// ---------------------------------------------------------------------------------------------
// Phase 4: social
// ---------------------------------------------------------------------------------------------

/**
 * Phase 4: friends, friends' libraries, reviews. Results of the RPCs of
 * `supabase/migrations/20261211190000_phase4_friends.sql`, `…190100_phase4_visibility_reviews.sql`
 * and `…190200_phase4_borrow_requests.sql`. A friend never receives lender-internal data:
 * no location, provenance, borrower, scan, status of a member, nor the names of members who
 * are not the caller's friends.
 */

// ---------------------------------------------------------------------------------------------
// People and friend requests
// ---------------------------------------------------------------------------------------------

/** The caller's relation to another person. */
export const PERSON_RELATIONS = ['friend', 'request_sent', 'request_received', 'none'] as const;
export const PersonRelationSchema = z.enum(PERSON_RELATIONS);
export type PersonRelation = z.infer<typeof PersonRelationSchema>;

/**
 * A row of `search_people(p_query)`: at least 3 letters (after trimming and removing accents;
 * digits and signs do not count) and at most 50 characters, word prefix, accents and case ignored,
 * at most 20, never the caller nor a person who opted out (`profiles.discoverable` false) unless
 * already a friend. Call it with POST (it records the throttle: 60 per 10 minutes).
 * Errors: `invalid_query`, `too_many_attempts`, `read_only_transaction`.
 */
export const PersonSchema = z.object({
  user_id: z.guid(),
  display_name: z.string(),
  avatar_url: z.string().nullable(),
  relation: PersonRelationSchema,
});
export type Person = z.infer<typeof PersonSchema>;
export const SearchPeopleSchema = z.array(PersonSchema);

/**
 * `send_friend_request(p_user_id)` (asking someone who asked me accepts their request),
 * `respond_to_friend_request(p_user_id, p_accept)`. Errors: `invalid_recipient`,
 * `user_not_found`, `friend_request_not_found`, `too_many_attempts` (20 new requests a day,
 * asking again within 30 days of a decline, or within 24 hours of withdrawing a request to the
 * same person). `cancel_friend_request(p_user_id)` returns a boolean. A person is notified of
 * requests from the same asker at most 3 times in 30 days (later ones arrive silently).
 */
export const FriendRequestResultSchema = z.object({
  user_id: z.guid(),
  relation: PersonRelationSchema,
});
export type FriendRequestResult = z.infer<typeof FriendRequestResultSchema>;

export const FriendRequestSchema = z.object({
  user_id: z.guid(),
  display_name: z.string(),
  avatar_url: z.string().nullable(),
  created_at: Timestamp,
});
export type FriendRequest = z.infer<typeof FriendRequestSchema>;

/** `my_friend_requests()`: pending requests, newest first. */
export const MyFriendRequestsSchema = z.object({
  incoming: z.array(FriendRequestSchema),
  outgoing: z.array(FriendRequestSchema),
});
export type MyFriendRequests = z.infer<typeof MyFriendRequestsSchema>;

// ---------------------------------------------------------------------------------------------
// Friends' libraries
// ---------------------------------------------------------------------------------------------

/**
 * `households.friends_visibility`, set by the owner with
 * `set_household_friends_visibility(p_household_id, p_visibility)`: `friends` (default) — the
 * friends of its account members see its books; `private` — they see nothing.
 */
export const FRIENDS_VISIBILITIES = ['private', 'friends'] as const;
export const FriendsVisibilitySchema = z.enum(FRIENDS_VISIBILITIES);
export type FriendsVisibility = z.infer<typeof FriendsVisibilitySchema>;

export const SetFriendsVisibilityResultSchema = z.object({
  household_id: z.guid(),
  friends_visibility: FriendsVisibilitySchema,
});

/** A friend among the members of a library (only people the caller is friends with). */
export const LibraryFriendSchema = z.object({
  user_id: z.guid(),
  display_name: z.string(),
});

/** A row of `friend_libraries(p_user_id)`. Error: `not_a_friend`. */
export const FriendLibrarySchema = z.object({
  household_id: z.guid(),
  name: z.string(),
  /** Copies not given away. */
  copies_count: z.number().int().nonnegative(),
  available_count: z.number().int().nonnegative(),
  /** Books in the library's wishlist (missing from answers before the wishlist). */
  wishlist_count: z.number().int().nonnegative().default(0),
  friends: z.array(LibraryFriendSchema),
});
export type FriendLibrary = z.infer<typeof FriendLibrarySchema>;
export const FriendLibrariesSchema = z.array(FriendLibrarySchema);

/**
 * `available`: at home without open offer or loan (borrow requests do not count). Anything else
 * is `lent`.
 */
export const COPY_AVAILABILITIES = ['available', 'lent'] as const;
export const CopyAvailabilitySchema = z.enum(COPY_AVAILABILITIES);
export type CopyAvailability = z.infer<typeof CopyAvailabilitySchema>;

export const FriendCopySchema = z.object({
  copy_id: z.guid(),
  work_key: z.string(),
  ol_work_id: z.string().nullable(),
  title: z.string(),
  authors: z.array(z.string()),
  /**
   * Open Library covers only (`https://covers.openlibrary.org/…`): any other URL and a cover
   * stored in the library's Storage are null (show the placeholder).
   */
  cover_url: z.string().nullable(),
  availability: CopyAvailabilitySchema,
});
export type FriendCopy = z.infer<typeof FriendCopySchema>;

/**
 * `friend_library_copies(p_household_id, p_query?, p_limit = 50 (max 100), p_offset = 0)`:
 * title order; `p_query` (2 to 100 characters) matches title or authors. Searched in Postgres,
 * not Meilisearch. Errors: `household_not_found` (not visible), `invalid_query`.
 */
export const FriendLibraryCopiesSchema = z.object({
  total: z.number().int().nonnegative(),
  items: z.array(FriendCopySchema),
});
export type FriendLibraryCopies = z.infer<typeof FriendLibraryCopiesSchema>;

// ---------------------------------------------------------------------------------------------
// Reviews and a friend's profile
// ---------------------------------------------------------------------------------------------

export const WorkBookSchema = z.object({
  title: z.string().nullable(),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
});
export type WorkBook = z.infer<typeof WorkBookSchema>;

/**
 * `upsert_review(p_member_id, p_work_key, p_rating?, p_comment?, p_private = false, p_title?,
 * p_authors?, p_cover_url?)`. Rating 1..5 or null, comment up to 2000 characters or null, not
 * both null. `p_title`/`p_authors`/`p_cover_url`: the book when the member's library has no copy
 * of the work (an Open Library cover only, else null; never taken from another library). Errors:
 * `member_not_found`, `invalid_work_key`, `invalid_rating`, `invalid_comment`, `empty_review`.
 * `delete_review(p_member_id, p_work_key)` returns a boolean. These RPCs are the only way to
 * write `reviews` (no direct insert, update or delete).
 */
export const ReviewSchema = z.object({
  member_id: z.guid(),
  work_key: z.string(),
  rating: z.number().int().min(1).max(5).nullable(),
  comment: z.string().nullable(),
  private: z.boolean(),
  title: z.string().nullable(),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type Review = z.infer<typeof ReviewSchema>;

export const WorkReviewSchema = z.object({
  /** Set for the members of the caller's libraries only. */
  member_id: z.guid().nullable(),
  /** Null for a managed profile. */
  user_id: z.guid().nullable(),
  author_name: z.string(),
  /** `library`: a member of one of my libraries; `friend`: a friend (one review per friend). */
  source: z.enum(['library', 'friend']),
  /** The caller can edit it (their own, or a managed profile of their library). */
  mine: z.boolean(),
  rating: z.number().int().nullable(),
  comment: z.string().nullable(),
  private: z.boolean(),
  created_at: Timestamp,
  updated_at: Timestamp,
});
export type WorkReview = z.infer<typeof WorkReviewSchema>;

/** `work_reviews(p_work_key)`: newest first. Error: `invalid_work_key`. */
export const WorkReviewsSchema = z.object({
  work_key: z.string(),
  count: z.number().int().nonnegative(),
  rating_count: z.number().int().nonnegative(),
  /** Average of the ratings listed, null without rating. */
  average: z.number().nullable(),
  reviews: z.array(WorkReviewSchema),
});
export type WorkReviews = z.infer<typeof WorkReviewsSchema>;

/**
 * `friend_profile(p_user_id)`. The reads and reviews are there only when the friend shares their
 * activity (`profiles.library_visibility` `friends` or `public`); never those of managed
 * profiles. Error: `not_a_friend`.
 */
export const FriendProfileSchema = z.object({
  user_id: z.guid(),
  display_name: z.string(),
  avatar_url: z.string().nullable(),
  shares_activity: z.boolean(),
  libraries: FriendLibrariesSchema,
  counts: z.object({
    read: z.number().int().nonnegative(),
    reviews: z.number().int().nonnegative(),
  }),
  /**
   * The 20 most recent works read. `book` is null when no copy of a library the caller sees (a
   * friend's library visible to them, or one they share) names the work.
   */
  recent_reads: z.array(
    z.object({
      work_key: z.string(),
      read_at: Timestamp,
      book: WorkBookSchema.nullable(),
    }),
  ),
  /**
   * The 20 most recent non-private reviews. `book`: from a library the caller sees, else the
   * review's own snapshot for a catalogue work; a custom work of a library the caller does not
   * see has a null title and no authors.
   */
  reviews: z.array(
    z.object({
      work_key: z.string(),
      rating: z.number().int().nullable(),
      comment: z.string().nullable(),
      book: WorkBookSchema,
      updated_at: Timestamp,
    }),
  ),
});
export type FriendProfile = z.infer<typeof FriendProfileSchema>;

// ---------------------------------------------------------------------------------------------
// Who has this book, borrow requests
// ---------------------------------------------------------------------------------------------

/**
 * A row of `friends_with_work(p_work_key)`: a copy (not given away) of the work in a library the
 * caller sees as a friend's. Ask for it with `request_loan(p_copy_id)` when `can_request`.
 */
export const FriendWithWorkSchema = z.object({
  household_id: z.guid(),
  library_name: z.string(),
  friends: z.array(LibraryFriendSchema),
  copy_id: z.guid(),
  title: z.string(),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
  availability: CopyAvailabilitySchema,
  /**
   * At home without pending offer or active loan, the caller has no open request on it, and no
   * member declined the caller's request for it in the last 7 days.
   */
  can_request: z.boolean(),
  /** The caller's own open request / offer / loan of this copy. */
  my_request: z
    .object({
      loan_id: z.guid(),
      status: z.enum(['requested', 'pending', 'active']),
    })
    .nullable(),
});
export type FriendWithWork = z.infer<typeof FriendWithWorkSchema>;
export const FriendsWithWorkSchema = z.array(FriendWithWorkSchema);
