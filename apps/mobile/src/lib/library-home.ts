import type { LibraryItem } from './library-docs';

/** What the library home shows above the full list. */
export type LibraryHome = {
  /** Copies of the library (given-away copies left out). */
  total: number;
  /** Copies lent to friends right now. */
  lentOut: number;
  /** Copies the profile wants to read. */
  toRead: number;
  /** "Ta pile à lire": books in progress first, then those waiting, newest first. */
  pile: LibraryItem[];
  /** "Rangés récemment": the latest copies added. */
  recent: LibraryItem[];
};

export const PILE_SIZE = 10;
export const RECENT_SIZE = 4;

type HomeItem = Pick<
  LibraryItem,
  'copy_id' | 'status' | 'created_at' | 'reading_by' | 'to_read_by' | 'household_id'
>;

/** The home of the active profile, from the library's own copies. Pure. */
export function libraryHome<T extends HomeItem>(
  items: readonly T[],
  memberId: string,
): Omit<LibraryHome, 'pile' | 'recent'> & { pile: T[]; recent: T[] } {
  const kept = items.filter((item) => item.household_id !== null && item.status !== 'given_away');
  const newest = [...kept].sort((a, b) => b.created_at - a.created_at);
  const reading = newest.filter((item) => item.reading_by.includes(memberId));
  const waiting = newest.filter(
    (item) => item.to_read_by.includes(memberId) && !item.reading_by.includes(memberId),
  );
  return {
    total: kept.length,
    lentOut: kept.filter((item) => item.status === 'lent_out').length,
    toRead: waiting.length,
    pile: [...reading, ...waiting].slice(0, PILE_SIZE),
    recent: newest.slice(0, RECENT_SIZE),
  };
}
