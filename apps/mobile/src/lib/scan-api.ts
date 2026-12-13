import {
  CommitScanSessionResultSchema,
  FUNCTION_NAMES,
  PhotoSearchResponseSchema,
  SCANS_BUCKET,
  ScanItemSchema,
  ScanPhotoSchema,
  ScanSessionSchema,
  ScanShelfResponseSchema,
  type CommitScanSessionResult,
  type PhotoSearchResponse,
  type ScanDecision,
  type ScanItem,
  type ScanPhoto,
  type ScanSession,
  type OcrLine,
  type ScanShelfResponse,
  type TileRect,
} from '@exlibris/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

import { invoke } from './functions';
import { supabase } from './supabase';

/**
 * Everything the app asks of the Phase 2 backend (shelf scan and photo search), in one typed
 * module: the `scan_*` tables (RLS, client-chosen ids), the `scans` Storage bucket, the
 * `scan-shelf` and `photo-search` Edge Functions and `commit_scan_session`.
 *
 * Rows are validated with the shared zod schemas. The generated database types predate these
 * tables' Phase 2 columns, so the queries go through an untyped view of the client.
 */
const db = supabase as unknown as SupabaseClient<any, 'public', 'public'>;

/** Postgres unique violation: the row is already there (a retried insert). */
const UNIQUE_VIOLATION = '23505';

const OPEN_STATUSES = ['capturing', 'processing', 'review'] as const;

/** Parses rows one by one: a row the app does not understand is dropped, not the whole list. */
function parseRows<T>(schema: z.ZodType<T>, rows: unknown[], what: string): T[] {
  const parsed: T[] = [];
  for (const row of rows) {
    const result = schema.safeParse(row);
    if (result.success) parsed.push(result.data);
    else console.warn(`Ignoring an unexpected ${what} row`, result.error.issues.slice(0, 3));
  }
  return parsed;
}

// ---------------------------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------------------------

/** Creates the session (idempotent: the id is chosen by the app). */
export async function createScanSession(sessionId: string, householdId: string): Promise<void> {
  const { error } = await db
    .from('scan_sessions')
    .insert({ id: sessionId, household_id: householdId });
  if (error && error.code !== UNIQUE_VIOLATION) throw error;
}

export type OpenScanSession = ScanSession & { photoCount: number };

const OpenSessionRowSchema = ScanSessionSchema.extend({
  scan_photos: z.array(z.object({ count: z.number() })).optional(),
});

/** Unfinished sessions of the household, newest first ("Reprendre le scan en cours"). */
export async function fetchOpenScanSessions(
  householdId: string,
  signal?: AbortSignal,
): Promise<OpenScanSession[]> {
  let request = db
    .from('scan_sessions')
    .select('*, scan_photos(count)')
    .eq('household_id', householdId)
    .in('status', [...OPEN_STATUSES])
    .order('created_at', { ascending: false })
    .limit(5);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  return parseRows(OpenSessionRowSchema, data ?? [], 'scan_sessions').map(
    ({ scan_photos, ...session }) => ({ ...session, photoCount: scan_photos?.[0]?.count ?? 0 }),
  );
}

export type ScanSessionBundle = {
  /** Null when the session does not exist (yet: it is created with the first photo). */
  session: ScanSession | null;
  photos: ScanPhoto[];
  items: ScanItem[];
};

export async function fetchScanSessionBundle(
  sessionId: string,
  signal?: AbortSignal,
): Promise<ScanSessionBundle> {
  const withSignal = <Q extends { abortSignal: (s: AbortSignal) => Q }>(query: Q) =>
    signal ? query.abortSignal(signal) : query;
  const [session, photos, items] = await Promise.all([
    withSignal(db.from('scan_sessions').select('*').eq('id', sessionId)).maybeSingle(),
    withSignal(
      db
        .from('scan_photos')
        .select('*')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true }),
    ),
    withSignal(
      db
        .from('scan_items')
        .select('*')
        .eq('session_id', sessionId)
        .order('created_at', { ascending: true })
        .limit(2000),
    ),
  ]);
  if (session.error) throw session.error;
  if (photos.error) throw photos.error;
  if (items.error) throw items.error;
  const parsedSession = session.data ? ScanSessionSchema.safeParse(session.data) : null;
  if (parsedSession && !parsedSession.success) {
    console.warn('Unexpected scan_sessions row', parsedSession.error.issues.slice(0, 3));
  }
  return {
    session: parsedSession?.success ? parsedSession.data : null,
    photos: parseRows(ScanPhotoSchema, photos.data ?? [], 'scan_photos'),
    items: parseRows(ScanItemSchema, items.data ?? [], 'scan_items'),
  };
}

export async function cancelScanSession(sessionId: string): Promise<void> {
  const { error } = await db
    .from('scan_sessions')
    .update({ status: 'cancelled' })
    .eq('id', sessionId);
  if (error) throw error;
}

// ---------------------------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------------------------

export type NewScanPhoto = {
  photoId: string;
  sessionId: string;
  /** Size of the image the tiles were cut from. */
  width: number;
  height: number;
  tiles: TileRect[];
  /** Text read on the phone (Apple text recognition); null when unavailable. */
  ocrLines?: OcrLine[] | null;
};

/** Creates the photo row before its files are uploaded (idempotent). */
export async function insertScanPhoto(photo: NewScanPhoto): Promise<void> {
  const { error } = await db.from('scan_photos').insert({
    // storage_path is derived by the database from the ids.
    id: photo.photoId,
    session_id: photo.sessionId,
    width: photo.width,
    height: photo.height,
    tiles: photo.tiles,
    ocr_lines: photo.ocrLines ?? null,
  });
  if (error && error.code !== UNIQUE_VIOLATION) throw error;
}

/** Uploads one JPEG to the `scans` bucket. A file already there (a retry) counts as uploaded. */
export async function uploadScanFile(path: string, body: ArrayBuffer): Promise<void> {
  const { error } = await supabase.storage
    .from(SCANS_BUCKET)
    .upload(path, body, { contentType: 'image/jpeg', upsert: false });
  if (!error) return;
  const status = 'statusCode' in error ? String(error.statusCode) : undefined;
  if (status === '409' || /already exists|duplicate/i.test(error.message)) return;
  throw error;
}

/** Starts (or retries, for a photo in error) the analysis of an uploaded photo. */
export function startScanShelf(photoId: string): Promise<ScanShelfResponse> {
  return invoke(FUNCTION_NAMES.scanShelf, { photoId }, ScanShelfResponseSchema);
}

/** Signed URLs of private scan images, keyed by path (missing paths are left out). */
export async function signScanPaths(
  paths: readonly string[],
  expiresIn = 3600,
): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (paths.length === 0) return urls;
  const { data, error } = await supabase.storage
    .from(SCANS_BUCKET)
    .createSignedUrls([...paths], expiresIn);
  if (error) throw error;
  for (const entry of data) {
    if (entry.path && entry.signedUrl && !entry.error) urls.set(entry.path, entry.signedUrl);
  }
  return urls;
}

// ---------------------------------------------------------------------------------------------
// Items and commit
// ---------------------------------------------------------------------------------------------

/** "Ajouter un livre oublié": a manual item of the session (no photo). */
export async function addManualScanItem(
  sessionId: string,
  title: string,
  author: string | null,
): Promise<ScanItem> {
  const { data, error } = await db
    .from('scan_items')
    .insert({
      // The database forces `source = 'manual'` for client inserts.
      session_id: sessionId,
      raw_title: title,
      raw_author: author,
    })
    .select('*')
    .single();
  if (error) throw error;
  return ScanItemSchema.parse(data);
}

export async function commitScanSession(
  sessionId: string,
  location: string | null,
  decisions: ScanDecision[],
): Promise<CommitScanSessionResult> {
  const { data, error } = await db.rpc('commit_scan_session', {
    p_session_id: sessionId,
    p_location: location,
    p_decisions: decisions,
  });
  if (error) throw error;
  return CommitScanSessionResultSchema.parse(data);
}

// ---------------------------------------------------------------------------------------------
// Photo search
// ---------------------------------------------------------------------------------------------

/** Vision call plus matching: slower than the other functions. */
const PHOTO_SEARCH_TIMEOUT_MS = 45_000;

export function searchByPhoto(path: string, signal?: AbortSignal): Promise<PhotoSearchResponse> {
  return invoke(
    FUNCTION_NAMES.photoSearch,
    { path },
    PhotoSearchResponseSchema,
    signal,
    PHOTO_SEARCH_TIMEOUT_MS,
  );
}

export async function uploadPhotoSearchImage(path: string, body: ArrayBuffer): Promise<void> {
  const { error } = await supabase.storage
    .from(SCANS_BUCKET)
    .upload(path, body, { contentType: 'image/jpeg', upsert: true });
  if (error) throw error;
}
