import { z } from 'zod';

import type { ListBook } from './reading-list-params';
import { sortListItems } from './reading-list-state';
import { supabase } from './supabase';

/**
 * Reading lists (GitHub issue #9): named, ordered lists of works of the active library. A list
 * holds works, not copies: whether the library has a book is worked out on display
 * (`reading-list-state.ts`).
 */

const ItemSchema = z.object({
  work_key: z.string(),
  added_at: z.string(),
  title_snapshot: z.string(),
  authors_snapshot: z.array(z.string()),
  cover_url_snapshot: z.string().nullable(),
});

const ListSchema = z.object({
  id: z.string(),
  household_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(['list', 'wishlist']),
  updated_at: z.string(),
  reading_list_items: z.array(ItemSchema),
});

export type ReadingListItem = {
  workKey: string;
  addedAt: string;
  title: string;
  authors: string[];
  coverUrl: string | null;
};

export type ReadingList = {
  id: string;
  householdId: string;
  name: string;
  description: string | null;
  /** 'wishlist': the library's one wishlist, seen by friends. */
  kind: 'list' | 'wishlist';
  updatedAt: string;
  /** The latest added first; screens re-sort with `sortListItems`. */
  items: ReadingListItem[];
};

export type { ListBook } from './reading-list-params';

const LIST_COLUMNS =
  'id, household_id, name, description, kind, updated_at, ' +
  'reading_list_items (work_key, added_at, title_snapshot, authors_snapshot, cover_url_snapshot)';

function toList(row: z.infer<typeof ListSchema>): ReadingList {
  return {
    id: row.id,
    householdId: row.household_id,
    name: row.name,
    description: row.description,
    kind: row.kind,
    updatedAt: row.updated_at,
    items: sortListItems(
      row.reading_list_items.map((item) => ({
        workKey: item.work_key,
        addedAt: item.added_at,
        title: item.title_snapshot,
        authors: item.authors_snapshot,
        coverUrl: item.cover_url_snapshot,
      })),
      'recent',
    ),
  };
}

/** The lists of a library: the wishlist first, then the most recently changed. */
export async function fetchReadingLists(
  householdId: string,
  signal?: AbortSignal,
): Promise<ReadingList[]> {
  let request = supabase
    .from('reading_lists')
    .select(LIST_COLUMNS)
    .eq('household_id', householdId)
    .order('updated_at', { ascending: false });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  const lists = z.array(ListSchema).parse(data).map(toList);
  return [
    ...lists.filter((list) => list.kind === 'wishlist'),
    ...lists.filter((list) => list.kind === 'list'),
  ];
}

/** The id of the library's wishlist, created on first use. */
export async function ensureWishlist(householdId: string): Promise<string> {
  const { data, error } = await supabase.rpc('ensure_wishlist', { p_household_id: householdId });
  if (error) throw error;
  return z.string().parse(data);
}

const FriendWishlistSchema = z.object({
  household_id: z.string(),
  name: z.string(),
  items: z.array(
    z.object({
      work_key: z.string(),
      title: z.string(),
      authors: z.array(z.string()),
      cover_url: z.string().nullable(),
      added_at: z.string(),
    }),
  ),
});

export type FriendWishlist = {
  householdId: string;
  name: string;
  items: (ListBook & { addedAt: string })[];
};

/** The wishlist of a friend's library, read only. */
export async function fetchFriendWishlist(
  householdId: string,
  signal?: AbortSignal,
): Promise<FriendWishlist> {
  let request = supabase.rpc('friend_wishlist', { p_household_id: householdId });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  const wishlist = FriendWishlistSchema.parse(data);
  return {
    householdId: wishlist.household_id,
    name: wishlist.name,
    items: wishlist.items.map((item) => ({
      workKey: item.work_key,
      title: item.title,
      authors: item.authors,
      coverUrl: item.cover_url,
      addedAt: item.added_at,
    })),
  };
}

/** One list, or null when it is gone (deleted, or another library's). */
export async function fetchReadingList(
  listId: string,
  signal?: AbortSignal,
): Promise<ReadingList | null> {
  let request = supabase.from('reading_lists').select(LIST_COLUMNS).eq('id', listId);
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request.maybeSingle();
  if (error) throw error;
  return data ? toList(ListSchema.parse(data)) : null;
}

export async function createReadingList(
  householdId: string,
  name: string,
  description: string | null,
): Promise<string> {
  const { data, error } = await supabase
    .from('reading_lists')
    .insert({ household_id: householdId, name, description })
    .select('id')
    .single();
  if (error) throw error;
  return z.object({ id: z.string() }).parse(data).id;
}

export async function updateReadingList(
  listId: string,
  name: string,
  description: string | null,
): Promise<void> {
  const { error } = await supabase
    .from('reading_lists')
    .update({ name, description })
    .eq('id', listId);
  if (error) throw error;
}

export async function deleteReadingList(listId: string): Promise<void> {
  const { error } = await supabase.from('reading_lists').delete().eq('id', listId);
  if (error) throw error;
}

/** Appends books at the end of a list; a book already in it stays put. Returns how many went in. */
export async function addToReadingList(
  listId: string,
  books: readonly ListBook[],
): Promise<number> {
  if (books.length === 0) return 0;
  const { data, error } = await supabase.rpc('add_reading_list_items', {
    p_list_id: listId,
    p_items: books.map((book) => ({
      work_key: book.workKey,
      title: book.title,
      authors: [...book.authors],
      cover_url: book.coverUrl,
    })),
  });
  if (error) throw error;
  return z.number().parse(data);
}

export async function removeFromReadingList(listId: string, workKey: string): Promise<void> {
  const { error } = await supabase
    .from('reading_list_items')
    .delete()
    .eq('list_id', listId)
    .eq('work_key', workKey);
  if (error) throw error;
}
