import type { AddedVia, ReadStatus, Tables } from '@exlibris/shared';

import { syncLibrary } from './functions';
import { fetchReads } from './library';
import type { ReadRow } from './read-status';
import { searchHealth } from './search-health';
import { supabase } from './supabase';

export type Copy = Tables<'copies'>;

export type CopyDetail = {
  copy: Copy;
  /** Reads of the work by the household's members. */
  reads: ReadRow[];
};

export async function fetchCopy(
  copyId: string,
  memberIds: readonly string[],
  signal?: AbortSignal,
): Promise<CopyDetail | null> {
  let request = supabase.from('copies').select('*').eq('id', copyId);
  if (signal) request = request.abortSignal(signal);
  const { data: copy, error } = await request.maybeSingle();
  if (error) throw error;
  if (!copy) return null;
  const reads = copy.work_key ? await fetchReads(memberIds, copy.work_key, signal) : [];
  return { copy, reads };
}

/** A catalogue work (from the search or an ISBN lookup). */
export type CatalogueBookInput = {
  kind: 'catalogue';
  olWorkId: string;
  olEditionId: string | null;
  isbn: string | null;
  title: string;
  authors: string[];
  coverUrl: string | null;
};

/** A book outside the catalogue, typed by hand. */
export type CustomBookInput = {
  kind: 'custom';
  title: string;
  authors: string[];
  isbn: string | null;
};

export type AddCopyInput = {
  householdId: string;
  book: CatalogueBookInput | CustomBookInput;
  location: string | null;
  addedVia: AddedVia;
};

/** Adds a copy through the `add_copy` RPC (which also creates the custom book if needed). */
export async function addCopy(input: AddCopyInput): Promise<Copy> {
  const { book } = input;
  const optional = <T>(value: T | null) => value ?? undefined;
  const { data, error } = await supabase.rpc('add_copy', {
    p_household_id: input.householdId,
    p_title: book.title,
    p_authors: book.authors,
    p_isbn: optional(book.isbn),
    p_location: optional(input.location),
    p_added_via: input.addedVia,
    ...(book.kind === 'catalogue'
      ? {
          p_ol_work_id: book.olWorkId,
          p_ol_edition_id: optional(book.olEditionId),
          p_cover_url: optional(book.coverUrl),
        }
      : { p_custom_source: 'manual' }),
  });
  if (error) throw error;
  return data;
}

export async function updateCopyLocation(copyId: string, location: string | null): Promise<Copy> {
  const { data, error } = await supabase
    .from('copies')
    .update({ location })
    .eq('id', copyId)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function deleteCopy(copyId: string): Promise<void> {
  const { error } = await supabase.from('copies').delete().eq('id', copyId);
  if (error) throw error;
}

export async function setReadStatus(
  memberId: string,
  workKey: string,
  status: ReadStatus | null,
): Promise<void> {
  const { error } = await supabase.rpc('set_read_status', {
    p_member_id: memberId,
    p_work_key: workKey,
    // Omitted (null): the RPC clears the status.
    p_status: status ?? undefined,
  });
  if (error) throw error;
}

/** Sets (or clears, with null) the status of many works at once for one profile. */
export async function setReadStatusMany(
  memberId: string,
  workKeys: readonly string[],
  status: ReadStatus | null,
): Promise<void> {
  const { error } = await supabase.rpc('set_read_status_many', {
    p_member_id: memberId,
    p_work_keys: [...workKeys],
    p_status: status ?? undefined,
  });
  if (error) throw error;
}

/**
 * Pushes the latest writes to the library index. Never throws: when the sync fails or times
 * out, the library reads from Postgres until a later sync succeeds.
 */
export async function syncLibraryIndex(): Promise<boolean> {
  try {
    const result = await syncLibrary();
    const fresh = !result.timedOut && result.pending === 0;
    if (fresh) searchHealth.markFresh();
    else searchHealth.markStale();
    return fresh;
  } catch (error) {
    console.warn('Library sync failed; the library reads from the database for now', error);
    searchHealth.markStale();
    return false;
  }
}

/**
 * Moves a copy of one of my libraries to another of mine (`move_copy`): at home, no open loan;
 * it arrives at home without location. `copy_not_available` otherwise.
 */
export async function moveCopy(copyId: string, householdId: string): Promise<void> {
  const { error } = await supabase.rpc('move_copy', {
    p_copy_id: copyId,
    p_household_id: householdId,
  });
  if (error) throw error;
}

export type CatalogueSuggestion = Tables<'catalogue_suggestions'>;

/** The catalogue work the daily check found for a custom book, unless a member said no. */
export async function fetchCatalogueSuggestion(
  copyId: string,
  signal?: AbortSignal,
): Promise<CatalogueSuggestion | null> {
  let request = supabase
    .from('catalogue_suggestions')
    .select('*')
    .eq('copy_id', copyId)
    .is('dismissed_at', null);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request.maybeSingle();
  if (error) throw error;
  return data;
}

/** Links the custom book (all its copies) to the suggested edition; reads and reviews follow. */
export async function acceptCatalogueSuggestion(copyId: string): Promise<void> {
  const { error } = await supabase.rpc('accept_catalogue_suggestion', { p_copy_id: copyId });
  if (error) throw error;
}

/** The copy stays a custom book; this work is not suggested again. */
export async function dismissCatalogueSuggestion(copyId: string): Promise<void> {
  const { error } = await supabase.rpc('dismiss_catalogue_suggestion', { p_copy_id: copyId });
  if (error) throw error;
}
