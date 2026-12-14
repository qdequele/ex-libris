import { describe, expect, it } from 'vitest';

import { nextLibrarySort, sortLibrary } from './library-sort';

const book = (title: string, authors: string[], created_at: number) => ({
  title,
  authors,
  created_at,
});

const books = [
  book('La Peste', ['Albert Camus'], 3),
  book('L’Étranger', ['Albert Camus'], 5),
  book('Dune', ['Frank Herbert'], 1),
  book('Les Années', ['Annie Ernaux'], 4),
  book('Anonyme', [], 2),
];

const titles = (list: { title: string }[]) => list.map((item) => item.title);

describe('sortLibrary', () => {
  it('sorts by title without the leading article', () => {
    expect(titles(sortLibrary(books, 'title'))).toEqual([
      'Les Années',
      'Anonyme',
      'Dune',
      'L’Étranger',
      'La Peste',
    ]);
  });

  it('sorts by surname, then by title, with unknown authors last', () => {
    expect(titles(sortLibrary(books, 'author'))).toEqual([
      'L’Étranger',
      'La Peste',
      'Les Années',
      'Dune',
      'Anonyme',
    ]);
  });

  it('sorts the latest added first', () => {
    expect(titles(sortLibrary(books, 'recent'))).toEqual([
      'L’Étranger',
      'Les Années',
      'La Peste',
      'Anonyme',
      'Dune',
    ]);
  });

  it('does not change the list it is given', () => {
    const before = titles(books);
    sortLibrary(books, 'title');
    expect(titles(books)).toEqual(before);
  });
});

describe('nextLibrarySort', () => {
  it('cycles through the three orders', () => {
    expect(nextLibrarySort('title')).toBe('author');
    expect(nextLibrarySort('author')).toBe('recent');
    expect(nextLibrarySort('recent')).toBe('title');
  });
});
