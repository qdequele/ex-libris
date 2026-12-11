import { describe, expect, it } from 'vitest';
import { BookDocSchema, BookHitSchema, coverUrl } from './book.ts';

const doc = {
  id: 'OL45883W',
  title: 'Le Petit Prince',
  subtitle: null,
  authors: ['Antoine de Saint-Exupéry'],
  first_publish_year: 1943,
  languages: ['fre', 'eng'],
  isbns: ['9782070612758'],
  editions_count: 412,
  cover_id: 10708272,
  subjects: ['Fairy tales'],
  popularity: 0.93,
};

describe('BookDocSchema', () => {
  it('accepts a catalogue document', () => {
    expect(BookDocSchema.parse(doc)).toEqual(doc);
  });

  it('rejects ids that are not Open Library work ids', () => {
    expect(BookDocSchema.safeParse({ ...doc, id: 'OL45883M' }).success).toBe(false);
    expect(BookDocSchema.safeParse({ ...doc, id: '/works/OL45883W' }).success).toBe(false);
  });

  it('parses a search hit that only carries the displayed attributes', () => {
    const hit = BookHitSchema.parse(doc);
    expect(hit).not.toHaveProperty('isbns');
    expect(hit.title).toBe('Le Petit Prince');
  });
});

describe('coverUrl', () => {
  it('builds an Open Library cover URL', () => {
    expect(coverUrl(10708272)).toBe('https://covers.openlibrary.org/b/id/10708272-M.jpg');
    expect(coverUrl(10708272, 'L')).toBe('https://covers.openlibrary.org/b/id/10708272-L.jpg');
  });

  it('returns null when there is no cover', () => {
    expect(coverUrl(null)).toBeNull();
    expect(coverUrl(-1)).toBeNull();
  });
});
