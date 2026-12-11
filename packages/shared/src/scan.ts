import { z } from 'zod';
import { BboxSchema, TileRectSchema } from './scan-geometry.ts';
import { OL_WORK_ID_REGEX } from './library.ts';

/**
 * Shelf scan and photo search: what the vision model returns, the rows the app reads
 * (`scan_photos`, `scan_items`), the decisions it sends to `commit_scan_session`, and the
 * contracts of the `scan-shelf` and `photo-search` Edge Functions.
 */

/** Private Storage bucket of the shelf photos, their tiles and the photo-search images. */
export const SCANS_BUCKET = 'scans';
/** Private Storage bucket of the visuals of custom books (`{household_id}/…`). */
export const COVERS_BUCKET = 'covers';

// ---------------------------------------------------------------------------------------------
// Storage paths
// ---------------------------------------------------------------------------------------------

/** Full photo, downscaled to `FULL_PHOTO_MAX_SIDE`: `{household_id}/{session_id}/{photo_id}.jpg`. */
export function scanPhotoPath(householdId: string, sessionId: string, photoId: string): string {
  return `${householdId}/${sessionId}/${photoId}.jpg`;
}

/** Tile `index` of a photo: `{household_id}/{session_id}/{photo_id}/tile-{index}.jpg`. */
export function scanTilePath(
  householdId: string,
  sessionId: string,
  photoId: string,
  index: number,
): string {
  return `${householdId}/${sessionId}/${photoId}/tile-${index}.jpg`;
}

/** Image of a photo search: `{household_id}/search/{uuid}.jpg` (deleted by the function). */
export function photoSearchPath(householdId: string, id: string): string {
  return `${householdId}/search/${id}.jpg`;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const PHOTO_SEARCH_PATH_REGEX = new RegExp(`^(${UUID})/search/${UUID}\\.(jpg|jpeg|png)$`);

// ---------------------------------------------------------------------------------------------
// Vision model output
// ---------------------------------------------------------------------------------------------

const nullableText = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? null : value),
  z.string().trim().max(500).nullable(),
);

/**
 * One spine or cover as returned by the model (see the prompt in
 * `supabase/functions/_shared/vision/prompt.ts`). `bbox` is in fractions of the image the model
 * saw; the pipeline maps it to the full photo. Lenient where models are sloppy (missing fields,
 * confidence as a string), strict on the shape.
 */
export const VisionBookSchema = z.object({
  /** Text read on the spine, even partial; null when unreadable. */
  title: nullableText.optional().transform((value) => value ?? null),
  author: nullableText.optional().transform((value) => value ?? null),
  confidence: z.coerce
    .number()
    .catch(0.5)
    .optional()
    .transform((value) => Math.min(1, Math.max(0, value ?? 0.5))),
  bbox: z.array(z.coerce.number()).length(4).nullable().optional().catch(null),
  notes: nullableText.optional().catch(null),
});
export type VisionBook = z.output<typeof VisionBookSchema>;

export const VisionOutputSchema = z.object({ books: z.array(VisionBookSchema) });
export type VisionOutput = z.output<typeof VisionOutputSchema>;

// ---------------------------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------------------------

export const MATCH_STATUSES = ['matched', 'ambiguous', 'not_found'] as const;
export const MatchStatusSchema = z.enum(MATCH_STATUSES);
export type MatchStatus = z.infer<typeof MatchStatusSchema>;

/** A catalogue work proposed for a scanned book (stored in `scan_items.candidates`). */
export const ScanCandidateSchema = z.object({
  work_id: z.string().regex(OL_WORK_ID_REGEX),
  title: z.string(),
  subtitle: z.string().nullable(),
  authors: z.array(z.string()),
  /** Open Library cover id: `coverUrl(cover_id)`. */
  cover_id: z.number().int().nullable(),
  first_publish_year: z.number().int().nullable(),
  editions_count: z.number().int().nonnegative(),
  /** Meilisearch ranking score of the hit, 0..1. */
  score: z.number().min(0).max(1),
  /** Similarity of the title read with this work's title, 0..1. */
  title_similarity: z.number().min(0).max(1),
  /** Author read consistent with this work's authors; null when no author was read. */
  author_match: z.boolean().nullable(),
});
export type ScanCandidate = z.infer<typeof ScanCandidateSchema>;

// ---------------------------------------------------------------------------------------------
// Rows read by the app (REST / Realtime)
// ---------------------------------------------------------------------------------------------

/** Postgres `timestamptz` as returned by PostgREST. */
const Timestamp = z.string().min(1);

export const SCAN_SESSION_STATUSES = [
  'capturing',
  'processing',
  'review',
  'completed',
  'cancelled',
] as const;
export const ScanSessionStatusSchema = z.enum(SCAN_SESSION_STATUSES);
export type ScanSessionStatus = z.infer<typeof ScanSessionStatusSchema>;

export const ScanSessionSchema = z.object({
  id: z.uuid(),
  household_id: z.uuid(),
  created_by: z.uuid().nullable(),
  status: ScanSessionStatusSchema,
  location: z.string().nullable(),
  created_at: Timestamp,
  completed_at: Timestamp.nullable(),
});
export type ScanSession = z.infer<typeof ScanSessionSchema>;

export const SCAN_PHOTO_STATUSES = ['uploaded', 'processing', 'done', 'error'] as const;
export const ScanPhotoStatusSchema = z.enum(SCAN_PHOTO_STATUSES);
export type ScanPhotoStatus = z.infer<typeof ScanPhotoStatusSchema>;

export const ScanPhotoSchema = z.object({
  id: z.uuid(),
  session_id: z.uuid(),
  /** `{household_id}/{session_id}/{id}.jpg`, set by the database. */
  storage_path: z.string(),
  status: ScanPhotoStatusSchema,
  /** Pixel size of the image the tiles were cut from (`TileGrid.width/height`). */
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  /** Tile `i` is `{photo_id}/tile-{i}.jpg`; empty: the full photo is analysed whole. */
  tiles: z.array(TileRectSchema),
  error: z.string().nullable(),
  attempts: z.number().int().nonnegative(),
  processing_started_at: Timestamp.nullable(),
  processed_at: Timestamp.nullable(),
  current_run_id: z.uuid().nullable(),
  created_at: Timestamp,
});
export type ScanPhoto = z.infer<typeof ScanPhotoSchema>;

export const SCAN_ITEM_SOURCES = ['vision', 'manual'] as const;
export const ScanItemSourceSchema = z.enum(SCAN_ITEM_SOURCES);

export const SCAN_RESOLUTIONS = ['accepted', 'chose_candidate', 'saved_custom', 'skipped'] as const;
export const ScanResolutionSchema = z.enum(SCAN_RESOLUTIONS);
export type ScanResolution = z.infer<typeof ScanResolutionSchema>;

/** A `scan_items` row. */
export const ScanItemSchema = z.object({
  id: z.uuid(),
  session_id: z.uuid(),
  /** Null for a book added by hand to the session. */
  photo_id: z.uuid().nullable(),
  source: ScanItemSourceSchema,
  raw_title: z.string().nullable(),
  raw_author: z.string().nullable(),
  confidence: z.number().nullable(),
  /** `[x, y, w, h]` in fractions of the full photo. */
  bbox: BboxSchema.nullable(),
  notes: z.string().nullable(),
  /** Spine seen but not readable (`raw_title` null): counted, never matched. */
  unreadable: z.boolean(),
  /** Null for a manual item. */
  match_status: MatchStatusSchema.nullable(),
  /** The work proposed when `matched` (= `candidates[0].work_id`). */
  proposed_work_id: z.string().nullable(),
  /** Matched: best first, then up to 2 alternatives. Ambiguous: top 3. Not found: empty. */
  candidates: z.array(ScanCandidateSchema),
  /** Same book already detected on another photo of the session (earlier item). */
  duplicate_of_item_id: z.uuid().nullable(),
  /** A copy of the proposed work already in the household ("déjà dans ta bibliothèque"). */
  existing_copy_id: z.uuid().nullable(),
  resolution: ScanResolutionSchema.nullable(),
  copy_id: z.uuid().nullable(),
  spine_crop_path: z.string().nullable(),
  run_id: z.uuid().nullable(),
  created_at: Timestamp,
  resolved_at: Timestamp.nullable(),
});
export type ScanItem = z.infer<typeof ScanItemSchema>;

// ---------------------------------------------------------------------------------------------
// commit_scan_session
// ---------------------------------------------------------------------------------------------

const DecisionBase = {
  item_id: z.uuid(),
  /** Overrides the session location for this copy. */
  location: z.string().max(200).nullable().optional(),
};

/**
 * What to do with one item. Items of the session without a decision are resolved as `skipped`.
 * - `accepted`: add a copy of `proposed_work_id` (only for a `matched` item).
 * - `chose_candidate`: add a copy of `work_id`. When the work is not among the item's
 *   `candidates` (a search done by the user, a manual item), `title` is required and `authors`
 *   / `cover_id` are used as the snapshot.
 * - `saved_custom`: create a custom book (`source = 'scan'`, title and authors default to what
 *   was read, `spine_crop_path` from the item) and a copy of it.
 * - `skipped`: nothing added.
 */
export const ScanDecisionSchema = z.discriminatedUnion('action', [
  z.object({ ...DecisionBase, action: z.literal('accepted') }),
  z.object({
    ...DecisionBase,
    action: z.literal('chose_candidate'),
    work_id: z.string().regex(OL_WORK_ID_REGEX),
    title: z.string().min(1).max(500).optional(),
    authors: z.array(z.string()).optional(),
    cover_id: z.number().int().positive().nullable().optional(),
  }),
  z.object({
    ...DecisionBase,
    action: z.literal('saved_custom'),
    title: z.string().min(1).max(500).optional(),
    authors: z.array(z.string()).optional(),
    /** Path in the `covers` bucket (`{household_id}/…`) of a visual uploaded by the app. */
    cover_path: z.string().optional(),
  }),
  z.object({ ...DecisionBase, action: z.literal('skipped') }),
]);
export type ScanDecision = z.infer<typeof ScanDecisionSchema>;
export const ScanDecisionsSchema = z.array(ScanDecisionSchema);

/** Result of `commit_scan_session`: counts over the whole session (same on a repeated call). */
export const CommitScanSessionResultSchema = z.object({
  sessionId: z.uuid(),
  /** Catalogue copies created from the session (`accepted` + `chose_candidate`). */
  added: z.number().int().nonnegative(),
  /** Custom books created (`saved_custom`). */
  custom: z.number().int().nonnegative(),
  /** Items skipped that were not in the library. */
  skipped: z.number().int().nonnegative(),
  /** Items skipped whose work was already in the library (`existing_copy_id`). */
  alreadyOwned: z.number().int().nonnegative(),
  /** Unreadable spines of the session (never added). */
  unreadable: z.number().int().nonnegative(),
});
export type CommitScanSessionResult = z.infer<typeof CommitScanSessionResultSchema>;

// ---------------------------------------------------------------------------------------------
// scan-shelf
// ---------------------------------------------------------------------------------------------

export const ScanShelfRequestSchema = z.object({
  photoId: z.uuid(),
  /** Re-run a photo that is already `done` (its unresolved items are replaced). */
  force: z.boolean().optional(),
});
export type ScanShelfRequest = z.infer<typeof ScanShelfRequestSchema>;

export const SCAN_SHELF_OUTCOMES = [
  /** 202: processing started in the background. */
  'started',
  /** 200: another run is in progress (started less than a few minutes ago). */
  'already_processing',
  /** 200: done already; pass `force: true` to re-run. */
  'already_done',
] as const;

export const ScanShelfResponseSchema = z.object({
  photoId: z.uuid(),
  outcome: z.enum(SCAN_SHELF_OUTCOMES),
  status: ScanPhotoStatusSchema,
  /** Run started by this call (`scan_photo_runs.id`), null when nothing was started. */
  runId: z.uuid().nullable(),
});
export type ScanShelfResponse = z.infer<typeof ScanShelfResponseSchema>;

// ---------------------------------------------------------------------------------------------
// photo-search
// ---------------------------------------------------------------------------------------------

/** Largest inline image accepted by photo-search (base64 characters, ~3 MB decoded). */
export const PHOTO_SEARCH_MAX_BASE64 = 4_000_000;

export const PhotoSearchRequestSchema = z.union([
  z.object({
    /** Image uploaded by the app to `scans/{household_id}/search/{uuid}.jpg` (≤ 1568 px). */
    path: z.string().regex(PHOTO_SEARCH_PATH_REGEX),
  }),
  z.object({
    /** Small image as base64 (no data: prefix), ≤ 1568 px. */
    image: z.string().min(100).max(PHOTO_SEARCH_MAX_BASE64),
    mimeType: z.enum(['image/jpeg', 'image/png']).default('image/jpeg'),
  }),
]);
export type PhotoSearchRequest = z.input<typeof PhotoSearchRequestSchema>;

/** A copy of the found work in one of the caller's households. */
export const OwnedCopySchema = z.object({
  id: z.uuid(),
  householdId: z.uuid(),
  title: z.string(),
  location: z.string().nullable(),
  status: z.enum(['home', 'lent_out', 'given_away']),
  /** Phase 3 (loans): who has it and since when; null until loans exist. */
  borrower: z.object({ name: z.string(), since: z.string() }).nullable(),
});
export type OwnedCopy = z.infer<typeof OwnedCopySchema>;

export const PhotoSearchBookSchema = z.object({
  /** What the model read. */
  title: z.string().nullable(),
  author: z.string().nullable(),
  confidence: z.number(),
  bbox: BboxSchema.nullable(),
  unreadable: z.boolean(),
  matchStatus: MatchStatusSchema,
  /** The work when `matched`, else null. */
  match: ScanCandidateSchema.nullable(),
  /** Matched: best first; ambiguous: top 3; not found: empty. */
  candidates: z.array(ScanCandidateSchema),
  /** True when a copy of the matched work (or, when ambiguous, of any candidate) is owned. */
  owned: z.boolean(),
  /** Copies of `match` (or of the candidates when ambiguous) in the caller's households. */
  copies: z.array(OwnedCopySchema.extend({ workId: z.string() })),
});
export type PhotoSearchBook = z.infer<typeof PhotoSearchBookSchema>;

export const PhotoSearchResponseSchema = z.object({
  books: z.array(PhotoSearchBookSchema),
  model: z.string(),
  latencyMs: z.number().int().nonnegative(),
});
export type PhotoSearchResponse = z.infer<typeof PhotoSearchResponseSchema>;
