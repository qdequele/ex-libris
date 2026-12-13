import type { CopyStatus, ReadStatus } from '@exlibris/shared';

import type { LibraryItem } from './library-docs';
import type { ReadRow } from './read-status';
import type { ReadingList, ReadingListItem } from './reading-lists';

/** Where a book of a list is: on the shelves, lent, given away, or not in the library. */
export type ListBookPlace = CopyStatus | 'missing';

export type ListBookState = {
  item: ReadingListItem;
  /** The library's copy of the work, if any (the one at home first). */
  copy: LibraryItem | null;
  place: ListBookPlace;
  /** Reading status of the active profile. */
  readStatus: ReadStatus | null;
};

export type ListProgress = {
  books: ListBookState[];
  total: number;
  /** Read by the active profile. */
  read: number;
  /** In the library (at home or lent). */
  owned: number;
};

const PLACE_RANK: Record<CopyStatus, number> = { home: 0, lent_out: 1, given_away: 2 };

/**
 * The state of each book of a list for the active profile: the library's copies (own copies
 * only, not the ones lent to the library) and the profile's reads.
 */
export function listProgress(
  items: readonly ReadingListItem[],
  library: readonly LibraryItem[],
  reads: readonly ReadRow[],
  memberId: string,
  householdId: string,
): ListProgress {
  const copies = new Map<string, LibraryItem>();
  for (const doc of library) {
    if (doc.household_id !== householdId || doc.work_key === '') continue;
    const current = copies.get(doc.work_key);
    if (!current || PLACE_RANK[doc.status] < PLACE_RANK[current.status]) {
      copies.set(doc.work_key, doc);
    }
  }
  const statuses = new Map<string, ReadStatus>();
  for (const read of reads) {
    if (read.member_id === memberId) statuses.set(read.work_key, read.status);
  }

  const books = items.map((item): ListBookState => {
    const copy = copies.get(item.workKey) ?? null;
    return {
      item,
      copy,
      place: copy ? copy.status : 'missing',
      readStatus: statuses.get(item.workKey) ?? null,
    };
  });
  return {
    books,
    total: books.length,
    read: books.filter((book) => book.readStatus === 'read').length,
    owned: books.filter((book) => book.place === 'home' || book.place === 'lent_out').length,
  };
}

/** The lists that hold a work. */
export function listsWith(lists: readonly ReadingList[], workKey: string): ReadingList[] {
  return lists.filter((list) => list.items.some((item) => item.workKey === workKey));
}

/** How a list is shown: the latest added first, or by title from A to Z. */
export type ListSort = 'recent' | 'title';
export const LIST_SORTS: readonly ListSort[] = ['recent', 'title'];

const byTitle = (a: { title: string }, b: { title: string }) =>
  a.title.localeCompare(b.title, 'fr', { sensitivity: 'base', numeric: true });

/** The books of a list in the chosen order; a list has no order of its own. */
export function sortListItems<T extends { title: string; addedAt: string; workKey: string }>(
  items: readonly T[],
  sort: ListSort,
): T[] {
  return [...items].sort((a, b) => {
    const order =
      sort === 'title'
        ? byTitle(a, b) || Date.parse(b.addedAt) - Date.parse(a.addedAt)
        : Date.parse(b.addedAt) - Date.parse(a.addedAt) || byTitle(a, b);
    return order || a.workKey.localeCompare(b.workKey);
  });
}
