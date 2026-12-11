import {
  LIBRARY_INDEX,
  LibraryDocSchema,
  ReadStatusSchema,
  type CopyStatus,
} from '@exlibris/shared';
import { z } from 'zod';

import { isAbortError } from './errors';
import {
  copyRowToDoc,
  loanToDoc,
  uniqueByCopy,
  withOwnReads,
  type CopyRow,
  type LibraryItem,
} from './library-docs';
import {
  buildLibraryFilter,
  containsPattern,
  hasActiveFilters,
  matchesFilters,
  type LibraryFilters,
} from './library-filters';
import type { ReadRow } from './read-status';
import { fetchMyLoans } from './loans';
import { searchHealth } from './search-health';
import { withSearchClient } from './search';
import { supabase } from './supabase';

/** Plenty for a personal library; FlatList virtualises the rendering. */
const LIBRARY_LIMIT = 500;

export type LibraryQuery = {
  householdId: string;
  /** The active profile, for the reading-status filter. */
  memberId: string;
  /** Members of the household (their reads are fetched by the Postgres fallback). */
  memberIds: readonly string[];
  query: string;
  filters: LibraryFilters;
};

export type LibrarySource = 'search' | 'database';

export type LibraryResult = {
  items: LibraryItem[];
  /** `database`: Meilisearch was unavailable (or behind), the list comes from Postgres. */
  source: LibrarySource;
};

/**
 * The shared schema, loosened for the borrower's own document of a borrowed copy (`copy_id`
 * set; no `household_id`, location, reads or rating). The shared schema is not changed: the
 * sync still writes the lender's shape with it.
 */
const LibraryHitsSchema = z.array(
  LibraryDocSchema.extend({
    copy_id: z.guid().nullable().optional(),
    household_id: z.guid().nullable().optional(),
    location: z.string().nullable().optional(),
    read_by: z.array(z.guid()).optional(),
    reading_by: z.array(z.guid()).optional(),
    to_read_by: z.array(z.guid()).optional(),
    rating_avg: z.number().nullable().optional(),
  }),
);

/**
 * Copies lent to the library carry no reads of its profiles (the lender's, or none): they get
 * the library's own reads, then the reading-status filter, applied here rather than in the
 * index for that reason.
 */
async function withBorrowedReads(
  items: LibraryItem[],
  params: LibraryQuery,
  signal?: AbortSignal,
): Promise<LibraryItem[]> {
  if (items.length === 0) return items;
  const reads = await fetchReads(params.memberIds, undefined, signal);
  return items
    .map((item) => withOwnReads(item, reads))
    .filter((item) => matchesFilters(item, params.memberId, params.filters));
}

/**
 * Searches the library in Meilisearch, or falls back to Postgres when search is unavailable
 * (no token, network error, index behind the database). Only an abort is rethrown.
 */
export async function searchLibrary(
  params: LibraryQuery,
  signal?: AbortSignal,
): Promise<LibraryResult> {
  if (searchHealth.get().indexStale) return listFromDatabase(params, signal);

  try {
    const items = await withSearchClient(async (client) => {
      const query = params.query.trim();
      const response = await client.index(LIBRARY_INDEX).search(
        query,
        {
          filter: buildLibraryFilter(params.householdId, params.memberId, params.filters),
          limit: LIBRARY_LIMIT,
          sort: query === '' ? ['created_at:desc'] : undefined,
        },
        { signal },
      );
      return uniqueByCopy(LibraryHitsSchema.parse(response.hits));
    });
    if (params.filters.scope === 'borrowed') {
      return { items: await withBorrowedReads(items, params, signal), source: 'search' };
    }

    // An empty index while the database has copies: the sync is behind or broken.
    if (
      items.length === 0 &&
      params.filters.scope === 'mine' &&
      params.query.trim() === '' &&
      !hasActiveFilters(params.filters)
    ) {
      const count = await countCopies(params.householdId, signal);
      if (count > 0) return listFromDatabase(params, signal);
    }
    return { items, source: 'search' };
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error;
    console.warn('Library search unavailable, reading from the database', error);
    return listFromDatabase(params, signal);
  }
}

const COPY_COLUMNS =
  'id, household_id, work_key, ol_work_id, isbn, title_snapshot, authors_snapshot, ' +
  'cover_url_snapshot, status, location, added_via, created_at';

async function countCopies(householdId: string, signal?: AbortSignal): Promise<number> {
  let request = supabase
    .from('copies')
    .select('id', { count: 'exact', head: true })
    .eq('household_id', householdId);
  if (signal) request = request.abortSignal(signal);
  const { count, error } = await request;
  if (error) throw error;
  return count ?? 0;
}

const ReadRowsSchema = z.array(
  z.object({
    member_id: z.string(),
    work_key: z.string(),
    status: ReadStatusSchema,
    finished_at: z.string().nullable(),
  }),
);

/** The reads of the given members (RLS limits them to the caller's households). */
export async function fetchReads(
  memberIds: readonly string[],
  workKey?: string,
  signal?: AbortSignal,
): Promise<ReadRow[]> {
  if (memberIds.length === 0) return [];
  let request = supabase
    .from('reads')
    .select('member_id, work_key, status, finished_at')
    .in('member_id', [...memberIds]);
  if (workKey !== undefined) request = request.eq('work_key', workKey);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  return ReadRowsSchema.parse(data);
}

/** The Postgres fallback: a title `ilike`, the same filters, newest first. */
export async function listFromDatabase(
  params: LibraryQuery,
  signal?: AbortSignal,
): Promise<LibraryResult> {
  if (params.filters.scope === 'borrowed') return listBorrowed(params, signal);
  let request = supabase
    .from('copies')
    .select(COPY_COLUMNS)
    .eq('household_id', params.householdId)
    .order('created_at', { ascending: false })
    .limit(LIBRARY_LIMIT);
  const query = params.query.trim();
  if (query !== '') request = request.ilike('title_snapshot', containsPattern(query));
  if (params.filters.location !== null) request = request.eq('location', params.filters.location);
  if (params.filters.status !== null) request = request.eq('status', params.filters.status);
  if (signal) request = request.abortSignal(signal);

  const [{ data, error }, reads] = await Promise.all([
    request.overrideTypes<CopyRow[], { merge: false }>(),
    fetchReads(params.memberIds, undefined, signal),
  ]);
  if (error) throw error;

  const items = data
    .map((row) => copyRowToDoc(row, reads))
    .filter((doc) => matchesFilters(doc, params.memberId, params.filters));
  return { items, source: 'database' };
}

/** "Prêtés par mes amis" without search: the active loans to the library, from `my_loans`. */
async function listBorrowed(params: LibraryQuery, signal?: AbortSignal): Promise<LibraryResult> {
  const loans = await fetchMyLoans(signal);
  const query = params.query.trim().toLocaleLowerCase('fr-FR');
  const items = loans.borrowed
    .filter((loan) => loan.status === 'active' && loan.to_household_id === params.householdId)
    .map(loanToDoc)
    .filter((doc) => query === '' || doc.title.toLocaleLowerCase('fr-FR').includes(query));
  return { items: await withBorrowedReads(items, params, signal), source: 'database' };
}

/** Distinct locations of the household, for the location filter and the add form. */
export async function fetchLocations(householdId: string): Promise<string[]> {
  const { data, error } = await supabase
    .from('copies')
    .select('location')
    .eq('household_id', householdId)
    .not('location', 'is', null)
    .limit(1000);
  if (error) throw error;
  const locations = new Set<string>();
  for (const row of data) if (row.location) locations.add(row.location);
  return [...locations].sort((a, b) => a.localeCompare(b, 'fr-FR'));
}

/** Catalogue works of the household among `olWorkIds` ("Déjà dans ta bibliothèque"). */
export async function fetchOwnedWorkIds(
  householdId: string,
  olWorkIds: readonly string[],
): Promise<Set<string>> {
  if (olWorkIds.length === 0) return new Set();
  const { data, error } = await supabase
    .from('copies')
    .select('ol_work_id')
    .eq('household_id', householdId)
    .in('ol_work_id', [...olWorkIds]);
  if (error) throw error;
  return new Set(data.flatMap((row) => (row.ol_work_id ? [row.ol_work_id] : [])));
}

export type { CopyStatus };
