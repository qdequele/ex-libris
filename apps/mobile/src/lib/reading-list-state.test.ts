import { describe, expect, it } from 'vitest';

import type { LibraryItem } from './library-docs';
import { listProgress, listsWith, sortListItems } from './reading-list-state';
import { decodeListBooks, encodeListBooks } from './reading-list-params';
import type { ReadingList } from './reading-lists';

const HOME = 'h1';

function copy(workKey: string, status: LibraryItem['status'], householdId = HOME): LibraryItem {
  return {
    id: `${workKey}-${status}`,
    copy_id: `${workKey}-${status}`,
    household_id: householdId,
    work_key: workKey,
    ol_work_id: null,
    isbn: null,
    title: workKey,
    authors: [],
    cover_url: null,
    status,
    location: null,
    added_via: 'manual',
    created_at: 0,
    read_by: [],
    reading_by: [],
    to_read_by: [],
    rating_avg: null,
    borrower_name: null,
  };
}

const item = (workKey: string, day: number, title = workKey) => ({
  workKey,
  addedAt: `2026-12-${String(day).padStart(2, '0')}T10:00:00+00:00`,
  title,
  authors: [],
  coverUrl: null,
});

describe('listProgress', () => {
  const items = [item('ol:OL1W', 1), item('ol:OL2W', 2), item('ol:OL3W', 3), item('ol:OL4W', 4)];
  const library = [
    copy('ol:OL1W', 'lent_out'),
    copy('ol:OL1W', 'home'),
    copy('ol:OL2W', 'lent_out'),
    // Lent to the library by a friend: not the library's own book.
    copy('ol:OL3W', 'home', 'other'),
  ];
  const reads = [
    { member_id: 'me', work_key: 'ol:OL1W', status: 'read' as const, finished_at: null },
    { member_id: 'me', work_key: 'ol:OL4W', status: 'read' as const, finished_at: null },
    { member_id: 'someone', work_key: 'ol:OL2W', status: 'read' as const, finished_at: null },
  ];
  const progress = listProgress(items, library, reads, 'me', HOME);

  it('tells where each book is, the copy at home first', () => {
    expect(progress.books.map((book) => book.place)).toEqual([
      'home',
      'lent_out',
      'missing',
      'missing',
    ]);
    expect(progress.books[0]?.copy?.copy_id).toBe('ol:OL1W-home');
    expect(progress.owned).toBe(2);
  });

  it('counts what the active profile read, owned or not', () => {
    expect(progress.books.map((book) => book.readStatus)).toEqual(['read', null, null, 'read']);
    expect(progress.read).toBe(2);
    expect(progress.total).toBe(4);
  });
});

describe('list helpers', () => {
  it('finds the lists holding a work', () => {
    const lists = [
      { id: 'a', items: [item('ol:OL1W', 1)] },
      { id: 'b', items: [item('ol:OL2W', 1)] },
    ] as unknown as ReadingList[];
    expect(listsWith(lists, 'ol:OL2W').map((list) => list.id)).toEqual(['b']);
  });

  it('sorts the latest added first, then by title', () => {
    const items = [item('a', 1, 'Zola'), item('b', 3, 'Balzac'), item('c', 3, 'Âme')];
    expect(sortListItems(items, 'recent').map((i) => i.workKey)).toEqual(['c', 'b', 'a']);
  });

  it('sorts by title from A to Z, accents and numbers in French order', () => {
    const items = [
      item('a', 1, 'Tome 10'),
      item('b', 2, 'éclat'),
      item('c', 3, 'Tome 2'),
      item('d', 4, 'Eau'),
    ];
    expect(sortListItems(items, 'title').map((i) => i.title)).toEqual([
      'Eau',
      'éclat',
      'Tome 2',
      'Tome 10',
    ]);
  });

  it('carries books through route params, and rejects anything else', () => {
    const books = [{ workKey: 'ol:OL1W', title: 'Un', authors: ['A'], coverUrl: null }];
    expect(decodeListBooks(encodeListBooks(books))).toEqual(books);
    expect(decodeListBooks('not json')).toEqual([]);
    expect(decodeListBooks('[{"workKey": ""}]')).toEqual([]);
  });
});
