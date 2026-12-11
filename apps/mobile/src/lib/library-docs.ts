import { AddedViaSchema, CopyStatusSchema, type LibraryDoc, type Loan } from '@exlibris/shared';

import { statusListsFromReads, type ReadRow } from './read-status';

/**
 * A library document as the app uses it. The borrower of an active loan may get a document of
 * its own (not the lender's): its `id` is then not the copy id, `copy_id` is, and it has no
 * `household_id`, location or reads. `copy_id` is always set here (`copy_id ?? id`), and
 * `household_id` is null when the document had none.
 */
export type LibraryItem = Omit<LibraryDoc, 'household_id'> & {
  household_id: string | null;
  copy_id: string;
};

/** The search document as the index may hold it: lender's shape or borrower's shape. */
export type LibraryHit = Omit<
  LibraryDoc,
  'household_id' | 'location' | 'read_by' | 'reading_by' | 'to_read_by' | 'rating_avg'
> &
  Partial<Pick<LibraryDoc, 'location' | 'read_by' | 'reading_by' | 'to_read_by' | 'rating_avg'>> & {
    household_id?: string | null;
    copy_id?: string | null;
  };

export function toLibraryItem(hit: LibraryHit): LibraryItem {
  return {
    ...hit,
    copy_id: hit.copy_id ?? hit.id,
    household_id: hit.household_id ?? null,
    location: hit.location ?? null,
    read_by: hit.read_by ?? [],
    reading_by: hit.reading_by ?? [],
    to_read_by: hit.to_read_by ?? [],
    rating_avg: hit.rating_avg ?? null,
  };
}

/**
 * One item per copy. While both document shapes exist, a borrowed copy may match twice (the
 * lender's document and the borrower's own): the borrower's one (`copy_id` set) wins.
 */
export function uniqueByCopy(hits: readonly LibraryHit[]): LibraryItem[] {
  const byCopy = new Map<string, LibraryItem>();
  for (const hit of hits) {
    const item = toLibraryItem(hit);
    const current = byCopy.get(item.copy_id);
    if (!current || (hit.copy_id && current.copy_id === current.id)) byCopy.set(item.copy_id, item);
  }
  return [...byCopy.values()];
}

/**
 * A copy lent to the library with the reads of the library's own profiles. Reads attach to the
 * work and the profile, so the lender's reads (or none, on the borrower's document) are replaced.
 */
export function withOwnReads(item: LibraryItem, reads: readonly ReadRow[]): LibraryItem {
  return { ...item, ...statusListsFromReads(reads, item.work_key) };
}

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
export function copyRowToDoc(row: CopyRow, reads: readonly ReadRow[]): LibraryItem {
  const workKey = row.work_key ?? (row.ol_work_id ? `ol:${row.ol_work_id}` : '');
  const status = CopyStatusSchema.safeParse(row.status);
  const addedVia = AddedViaSchema.safeParse(row.added_via);
  return {
    id: row.id,
    copy_id: row.id,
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

/**
 * A copy lent to me, as a library document, for the Postgres fallback of "Prêtés par mes amis"
 * (built from `my_loans`, since RLS does not let me read the lender's copies).
 */
export function loanToDoc(loan: Loan): LibraryItem {
  const startedAt = loan.started_at ? Math.floor(Date.parse(loan.started_at) / 1000) : null;
  return {
    id: loan.copy_id,
    copy_id: loan.copy_id,
    household_id: loan.from_household_id,
    work_key: loan.book.work_key ?? `copy:${loan.copy_id}`,
    ol_work_id: null,
    isbn: null,
    title: loan.book.title,
    authors: loan.book.authors,
    cover_url: loan.book.cover_url,
    status: 'lent_out',
    location: null,
    added_via: 'manual',
    created_at: Math.floor(Date.parse(loan.created_at) / 1000),
    read_by: [],
    reading_by: [],
    to_read_by: [],
    rating_avg: null,
    borrower_name: loan.borrower_name,
    owner_library_name: loan.from_household_name,
    loan_id: loan.id,
    loan_type: loan.type,
    loan_status: loan.status === 'pending' ? 'pending' : 'active',
    lender_name: loan.lender_name,
    borrower_household_id: loan.to_household_id,
    loan_started_at: startedAt,
    loan_due_date: loan.due_date,
  };
}

/** A copy of another library, shown because it is lent to the active one. */
export function isBorrowedDoc(
  doc: Pick<LibraryItem, 'household_id'>,
  householdId: string,
): boolean {
  return doc.household_id !== householdId;
}

/**
 * The loan line of a copy in the library: "Prêté à Paul" on my copies, "Prêté par Quentin" on
 * the copies lent to me. Null when the copy has no open loan worth showing.
 */
export function loanLineOf(
  doc: Pick<
    LibraryItem,
    'household_id' | 'borrower_name' | 'lender_name' | 'owner_library_name' | 'loan_status'
  >,
  householdId: string,
  labels: { lentTo: (name: string) => string; lentBy: (name: string) => string },
): string | null {
  if (isBorrowedDoc(doc, householdId)) {
    const lender = doc.lender_name ?? doc.owner_library_name;
    return lender ? labels.lentBy(lender) : null;
  }
  if (doc.loan_status === 'active' && doc.borrower_name) return labels.lentTo(doc.borrower_name);
  return null;
}
