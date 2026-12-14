import { authorsOf, compareBooks } from './author-directory';

/** Orders of the library list: by title, by author's surname, or newest first. */
export const LIBRARY_SORTS = ['title', 'author', 'recent'] as const;
export type LibrarySort = (typeof LIBRARY_SORTS)[number];

type SortableBook = { title: string; authors: readonly string[]; created_at: number };

/** The order after this one, for a button that cycles through them. */
export function nextLibrarySort(sort: LibrarySort): LibrarySort {
  return LIBRARY_SORTS[(LIBRARY_SORTS.indexOf(sort) + 1) % LIBRARY_SORTS.length] ?? 'title';
}

/**
 * The books in the chosen order, as a new array. Pure.
 * - `title`: A to Z without the leading article ("L’Étranger" is under E), volumes in order.
 * - `author`: by the first author's surname, then by title; books without an author come last.
 * - `recent`: latest added first.
 */
export function sortLibrary<T extends SortableBook>(books: readonly T[], sort: LibrarySort): T[] {
  if (sort === 'recent') return [...books].sort((a, b) => b.created_at - a.created_at);
  if (sort === 'title') return [...books].sort(compareBooks);
  const keyed = books.map((book) => ({ book, key: authorsOf(book)[0]?.sortKey ?? null }));
  keyed.sort((a, b) => {
    if (a.key === null || b.key === null) {
      if (a.key !== b.key) return a.key === null ? 1 : -1;
      return compareBooks(a.book, b.book);
    }
    return a.key.localeCompare(b.key, 'fr') || compareBooks(a.book, b.book);
  });
  return keyed.map((entry) => entry.book);
}
