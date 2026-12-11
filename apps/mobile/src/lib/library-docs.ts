import { AddedViaSchema, CopyStatusSchema, type LibraryDoc } from '@exlibris/shared';

import { statusListsFromReads, type ReadRow } from './read-status';

/** The columns of `copies` the Postgres fallback reads. */
export type CopyRow = {
  id: string;
  household_id: string;
  work_key: string | null;
  ol_work_id: string | null;
  isbn: string | null;
  title_snapshot: string;
  authors_snapshot: string[];
  cover_url_snapshot: string | null;
  status: string;
  location: string | null;
  added_via: string;
  created_at: string;
};

/**
 * A `copies` row as an `exlibris_library` document, so both sources render the same way. Pure:
 * mirrors `public.library_documents()` (except `rating_avg` and `borrower_name`, not needed by
 * the list in Phase 1).
 */
export function copyRowToDoc(row: CopyRow, reads: readonly ReadRow[]): LibraryDoc {
  const workKey = row.work_key ?? (row.ol_work_id ? `ol:${row.ol_work_id}` : '');
  const status = CopyStatusSchema.safeParse(row.status);
  const addedVia = AddedViaSchema.safeParse(row.added_via);
  return {
    id: row.id,
    household_id: row.household_id,
    work_key: workKey,
    ol_work_id: row.ol_work_id,
    isbn: row.isbn,
    title: row.title_snapshot,
    authors: row.authors_snapshot,
    cover_url: row.cover_url_snapshot,
    status: status.success ? status.data : 'home',
    location: row.location,
    added_via: addedVia.success ? addedVia.data : 'manual',
    created_at: Math.floor(Date.parse(row.created_at) / 1000),
    ...statusListsFromReads(reads, workKey),
    rating_avg: null,
    borrower_name: null,
  };
}
