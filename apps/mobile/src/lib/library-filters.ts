import type { CopyStatus } from '@exlibris/shared';

import type { LibraryItem } from './library-docs';

import { readStatusOf } from './read-status';

/**
 * Filters of "Ma bibliothèque". The reading-status filter is relative to the active profile
 * ("who is reading"). Pure: shared by the Meilisearch query and the Postgres fallback.
 */

export const READ_FILTERS = ['all', 'read', 'reading', 'to_read', 'unread'] as const;
export type ReadFilter = (typeof READ_FILTERS)[number];

/** `mine`: copies of the active library. `borrowed`: copies lent to it ("Prêtés par mes amis"). */
export type LibraryScope = 'mine' | 'borrowed';

export type LibraryFilters = {
  scope: LibraryScope;
  read: ReadFilter;
  /** Exact location, or null for every location. */
  location: string | null;
  /** Copy status, or null for every status. */
  status: CopyStatus | null;
};

export const DEFAULT_FILTERS: LibraryFilters = {
  scope: 'mine',
  read: 'all',
  location: null,
  status: null,
};

export function hasActiveFilters(filters: LibraryFilters): boolean {
  return filters.read !== 'all' || filters.location !== null || filters.status !== null;
}

/** A Meilisearch filter string literal: double quotes, with `\` and `"` escaped. */
export function quoteFilterValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Meilisearch filter expressions (an array is an AND). The tenant token already restricts the
 * index to the caller's households and the copies lent to them; the first clause picks the
 * active library's own copies, or the copies lent to it. Borrowed copies have no status,
 * location or reading filter in the index.
 */
export function buildLibraryFilter(
  householdId: string,
  memberId: string,
  filters: LibraryFilters,
): string[] {
  const member = quoteFilterValue(memberId);
  const library = quoteFilterValue(householdId);
  const borrowed = filters.scope === 'borrowed';
  // Owner documents of the active library, or the borrower documents of the copies lent to it.
  const clauses = borrowed
    ? ['doc_kind = "borrower"', `borrower_household_id = ${library}`]
    : [`household_id = ${library}`];
  // A borrowed copy's document has the lender's reads, or none: its status filter is applied
  // after the search, with the library's own reads (`searchLibrary`).
  if (borrowed) return clauses;
  switch (filters.read) {
    case 'read':
      clauses.push(`read_by = ${member}`);
      break;
    case 'reading':
      clauses.push(`reading_by = ${member}`);
      break;
    case 'to_read':
      clauses.push(`to_read_by = ${member}`);
      break;
    case 'unread':
      clauses.push(`NOT read_by = ${member}`);
      break;
    case 'all':
      break;
  }
  if (filters.location !== null) clauses.push(`location = ${quoteFilterValue(filters.location)}`);
  if (filters.status !== null) clauses.push(`status = ${quoteFilterValue(filters.status)}`);
  return clauses;
}

type FilterableDoc = Pick<
  LibraryItem,
  'read_by' | 'reading_by' | 'to_read_by' | 'location' | 'status'
>;

export function matchesReadFilter(doc: FilterableDoc, memberId: string, read: ReadFilter): boolean {
  const status = readStatusOf(doc, memberId);
  switch (read) {
    case 'all':
      return true;
    case 'unread':
      return status !== 'read';
    default:
      return status === read;
  }
}

/** Same semantics as `buildLibraryFilter`, for documents already in memory. */
export function matchesFilters(
  doc: FilterableDoc,
  memberId: string,
  filters: LibraryFilters,
): boolean {
  if (!matchesReadFilter(doc, memberId, filters.read)) return false;
  if (filters.scope === 'borrowed') return true;
  if (filters.location !== null && doc.location !== filters.location) return false;
  if (filters.status !== null && doc.status !== filters.status) return false;
  return true;
}

/** Escapes `%`, `_` and `\` so user input is matched literally by a Postgres `ilike`. */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** `%input%`, escaped, for a "contains" `ilike` on the title. */
export function containsPattern(input: string): string {
  return `%${escapeLikePattern(input.trim())}%`;
}
