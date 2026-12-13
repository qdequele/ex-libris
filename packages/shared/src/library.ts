import { z } from 'zod';
import { WORK_ID_REGEX } from './book.ts';

/**
 * Meilisearch index of the copies (one document per physical book), filled from Postgres by
 * the `sync-library` Edge Function. Searched by the app with a tenant token that restricts it
 * to the caller's households.
 */
export const LIBRARY_INDEX = 'exlibris_library';

export const READ_STATUSES = ['to_read', 'reading', 'read'] as const;
export const ReadStatusSchema = z.enum(READ_STATUSES);
export type ReadStatus = z.infer<typeof ReadStatusSchema>;

export const COPY_STATUSES = ['home', 'lent_out', 'given_away'] as const;
export const CopyStatusSchema = z.enum(COPY_STATUSES);
export type CopyStatus = z.infer<typeof CopyStatusSchema>;

export const ADDED_VIA = ['scan_shelf', 'isbn', 'search', 'manual', 'gift', 'loan_in'] as const;
export const AddedViaSchema = z.enum(ADDED_VIA);
export type AddedVia = z.infer<typeof AddedViaSchema>;

export const CUSTOM_BOOK_SOURCES = ['scan', 'manual', 'photo_search'] as const;
export const CustomBookSourceSchema = z.enum(CUSTOM_BOOK_SOURCES);
export type CustomBookSource = z.infer<typeof CustomBookSourceSchema>;

export const LIBRARY_VISIBILITIES = ['private', 'friends', 'public'] as const;
export const LibraryVisibilitySchema = z.enum(LIBRARY_VISIBILITIES);
export type LibraryVisibility = z.infer<typeof LibraryVisibilitySchema>;

export const OL_EDITION_ID_REGEX = /^OL\d+M$/;

/**
 * Key of a work in `reads`, `reviews` and `copies.work_key`: `ol:<catalogue work id>` for a
 * catalogue work, `custom:<custom_books.id>` for a book outside the catalogue. `ol:` dates from
 * when every catalogue work was Open Library's: it now prefixes any `WORK_ID_REGEX` id, as the
 * column `ol_work_id` holds any. Same rule as the database CHECK (`private.is_valid_work_key`).
 */
export const WORK_KEY_REGEX =
  /^(ol:(OL\d+W|BNF[0-9a-f]{16}W)|custom:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
export const WorkKeySchema = z.string().regex(WORK_KEY_REGEX);
export type WorkKey = z.infer<typeof WorkKeySchema>;

/** The work key of a catalogue work. */
export function olWorkKey(olWorkId: string): string {
  if (!WORK_ID_REGEX.test(olWorkId)) throw new Error(`Not a catalogue work id: ${olWorkId}`);
  return `ol:${olWorkId}`;
}

export function customWorkKey(customBookId: string): string {
  const key = `custom:${customBookId.toLowerCase()}`;
  if (!WORK_KEY_REGEX.test(key)) throw new Error(`Not a custom book id: ${customBookId}`);
  return key;
}

/** The work key of a copy row (`ol_work_id` xor `custom_book_id`). */
export function workKeyOf(copy: {
  ol_work_id: string | null;
  custom_book_id: string | null;
}): string {
  if (copy.ol_work_id) return olWorkKey(copy.ol_work_id);
  if (copy.custom_book_id) return customWorkKey(copy.custom_book_id);
  throw new Error('A copy has either ol_work_id or custom_book_id');
}

export type ParsedWorkKey =
  { kind: 'ol'; olWorkId: string } | { kind: 'custom'; customBookId: string };

export function parseWorkKey(key: string): ParsedWorkKey | null {
  if (!WORK_KEY_REGEX.test(key)) return null;
  return key.startsWith('ol:')
    ? { kind: 'ol', olWorkId: key.slice(3) }
    : { kind: 'custom', customBookId: key.slice(7) };
}

export const LIBRARY_DOC_KINDS = ['owner', 'borrower'] as const;
export type LibraryDocKind = (typeof LIBRARY_DOC_KINDS)[number];

/**
 * A document of the library index, as produced by `private.library_document_rows()` in
 * Postgres. Member ids are `household_members.id` (a profile, possibly managed), not user ids.
 *
 * Two kinds (`doc_kind`):
 * - `owner`: one per copy, `id` = `copy_id` = `copies.id`, visible to the copy's library
 *   (`household_id`). Carries everything about the copy, and the open loan from the lender's
 *   side (`borrower_name`).
 * - `borrower`: one per active loan to a library, `id` = the loan id, `copy_id` = the copy,
 *   visible to the borrowing library (`borrower_household_id`). Book and loan fields only: no
 *   `household_id`, `location`, read arrays, `rating_avg` or `borrower_name`.
 * Read the copy id as `doc.copy_id ?? doc.id` (documents indexed before `copy_id` have none).
 */
export const LibraryDocSchema = z.object({
  /**
   * The copy id (owner document) or the loan id (borrower document). Any UUID-shaped id
   * (`z.guid()`), not only RFC 9562 ones: Postgres accepts ids such as
   * `11111111-1111-1111-1111-111111111111`, and one such row must not stop the sync.
   */
  id: z.guid(),
  /** `copies.id`. Optional only for documents indexed before it existed. */
  copy_id: z.guid().optional(),
  /** Optional only for documents indexed before it existed (they are owner documents). */
  doc_kind: z.enum(LIBRARY_DOC_KINDS).optional(),
  /** The copy's library. Owner documents only. */
  household_id: z.guid().optional(),
  work_key: WorkKeySchema,
  ol_work_id: z.string().regex(WORK_ID_REGEX).nullable(),
  isbn: z.string().nullable(),
  title: z.string().min(1),
  authors: z.array(z.string()),
  cover_url: z.string().nullable(),
  status: CopyStatusSchema,
  /** Owner documents only. */
  location: z.string().nullable().optional(),
  /** `loan_in` on a borrower document. */
  added_via: AddedViaSchema,
  /** Unix seconds: added to the library (owner), the loan started (borrower). */
  created_at: z.number().int(),
  /** Owner documents only. */
  read_by: z.array(z.guid()).optional(),
  reading_by: z.array(z.guid()).optional(),
  to_read_by: z.array(z.guid()).optional(),
  /**
   * Average rating (1..5) of the household's reviews of the work; null without ratings. Owner
   * documents only.
   */
  rating_avg: z.number().nullable().optional(),
  /**
   * Recipient of the copy's open loan or gift (pending or active): the borrower's display name, or
   * the free-text name. Null when the copy has no open loan, or for an invite not accepted yet.
   * Owner documents only.
   */
  borrower_name: z.string().nullable().optional(),
  /** Name of the library that owns the copy ("Prêté par Quentin" / "Bibliothèque de …"). */
  owner_library_name: z.string().nullable().optional(),
  /** The open loan or gift of the copy (pending or active), if any. */
  loan_id: z.guid().nullable().optional(),
  loan_type: z.enum(['loan', 'gift']).nullable().optional(),
  loan_status: z.enum(['pending', 'active']).nullable().optional(),
  /** Who lent it (display name of the user who called `lend_copy`). */
  lender_name: z.string().nullable().optional(),
  /**
   * The borrowing library: set on borrower documents only (the borrower's tenant token matches
   * them through it, `libraryFilter`).
   */
  borrower_household_id: z.guid().nullable().optional(),
  /** Unix seconds; set while active ("Prêté à Paul depuis le 3 mars"). */
  loan_started_at: z.number().int().nullable().optional(),
  /** `YYYY-MM-DD` or null. */
  loan_due_date: z.string().nullable().optional(),
});

export type LibraryDoc = z.infer<typeof LibraryDocSchema>;

/** Settings of `LIBRARY_INDEX`, applied by `pnpm ingest setup`. */
export const LIBRARY_SETTINGS = {
  searchableAttributes: ['title', 'authors', 'isbn', 'location'],
  filterableAttributes: [
    'household_id',
    'copy_id',
    'doc_kind',
    'status',
    'read_by',
    'reading_by',
    'to_read_by',
    'location',
    'work_key',
    'ol_work_id',
    'isbn',
    'borrower_household_id',
    'loan_status',
    'loan_type',
  ],
  sortableAttributes: ['created_at', 'title', 'loan_started_at'],
  // An ISBN must match exactly.
  typoTolerance: { enabled: true, disableOnAttributes: ['isbn'] },
} as const satisfies {
  searchableAttributes: readonly (keyof LibraryDoc)[];
  filterableAttributes: readonly (keyof LibraryDoc)[];
  sortableAttributes: readonly (keyof LibraryDoc)[];
  typoTolerance: { enabled: boolean; disableOnAttributes: readonly (keyof LibraryDoc)[] };
};

/** Meilisearch filter matching the documents of the given households. */
export function householdFilter(householdIds: readonly string[]): string {
  if (householdIds.length === 0) return 'household_id = "00000000-0000-0000-0000-000000000000"';
  return `household_id IN [${householdIds.map((id) => JSON.stringify(id)).join(', ')}]`;
}

/**
 * Tenant-token filter of the library index (Phase 3): the owner documents of the given
 * households' copies and the borrower documents of the copies lent to them (active loans). Needs `borrower_household_id` filterable
 * (`LIBRARY_SETTINGS`, `pnpm ingest setup`).
 */
export function libraryFilter(householdIds: readonly string[]): string {
  if (householdIds.length === 0) return householdFilter(householdIds);
  const list = householdIds.map((id) => JSON.stringify(id)).join(', ');
  return `household_id IN [${list}] OR borrower_household_id IN [${list}]`;
}
