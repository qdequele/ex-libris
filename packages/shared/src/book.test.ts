import { describe, expect, it } from 'vitest';
import { BookDocSchema, BookHitSchema, coverUrl, WORK_ID_REGEX } from './book.ts';

const doc = {
  key: 'OL24382006M',
  id: 'OL45883W',
  edition_id: 'OL24382006M',
  title: 'Le Petit Prince',
  subtitle: null,
  authors: ['Antoine de Saint-Exupéry'],
  first_publish_year: 1943,
  publish_year: 1999,
  languages: ['fre'],
  isbns: ['9782070612758'],
  publisher: 'Gallimard',
  editions_count: 412,
  cover_id: 10708272,
  edition_score: 1_101_999,
  popularity: 0.93,
  thema: ['YF'],
  dewey: '843.912',
  lcc: 'PQ2637',
};

describe('BookDocSchema', () => {
  it('accepts an edition document', () => {
    expect(BookDocSchema.parse(doc)).toEqual(doc);
  });

  it('accepts a document indexed before the classification, and rejects unknown categories', () => {
    const { thema: _thema, dewey: _dewey, lcc: _lcc, ...old } = doc;
    expect(BookDocSchema.parse(old)).toEqual({ ...old, thema: [], dewey: null, lcc: null });
    expect(BookDocSchema.safeParse({ ...doc, thema: ['ZZ'] }).success).toBe(false);
  });

  it('accepts the document of a work without editions, keyed by the work', () => {
    const work = { ...doc, key: 'OL45883W', edition_id: null, isbns: [], publisher: null };
    expect(BookDocSchema.safeParse(work).success).toBe(true);
  });

  it('accepts a BnF edition attached to an Open Library work, keyed by its ARK name', () => {
    const bnf = { ...doc, key: 'BNFcb34567890x', edition_id: null, cover_id: null };
    expect(BookDocSchema.safeParse(bnf).success).toBe(true);
    expect(BookDocSchema.safeParse({ ...bnf, key: 'BNF34567890' }).success).toBe(false);
    expect(BookDocSchema.safeParse({ ...bnf, id: 'BNFcb34567890x' }).success).toBe(false);
  });

  it('accepts a BnF edition of a work only the BnF describes', () => {
    const bnf = {
      ...doc,
      key: 'BNFcb45293987g',
      id: 'BNFc9fa3d05037c9d7aW',
      edition_id: null,
      cover_id: null,
    };
    expect(BookDocSchema.safeParse(bnf).success).toBe(true);
    expect(BookHitSchema.parse(bnf).id).toBe('BNFc9fa3d05037c9d7aW');
    expect(WORK_ID_REGEX.test('OL45883W')).toBe(true);
    for (const id of [
      'BNFc9fa3d05037c9d7a',
      'BNFC9FA3D05037C9D7AW',
      'BNFc9fa3d05W',
      'BNFcb45293987gW',
    ])
      expect(BookDocSchema.safeParse({ ...bnf, id }).success).toBe(false);
  });

  it('rejects ids that are not work ids', () => {
    expect(BookDocSchema.safeParse({ ...doc, id: 'OL45883M' }).success).toBe(false);
    expect(BookDocSchema.safeParse({ ...doc, id: '/works/OL45883W' }).success).toBe(false);
    expect(BookDocSchema.safeParse({ ...doc, edition_id: 'OL45883W' }).success).toBe(false);
  });

  it('parses a search hit with the edition to add', () => {
    const hit = BookHitSchema.parse(doc);
    expect(hit).not.toHaveProperty('edition_score');
    expect(hit).toMatchObject({
      id: 'OL45883W',
      edition_id: 'OL24382006M',
      isbns: ['9782070612758'],
    });
  });

  it('parses a hit of the previous work index, without edition', () => {
    const { key: _k, edition_id: _e, publish_year: _y, publisher: _p, isbns: _i, ...work } = doc;
    expect(BookHitSchema.parse(work)).toMatchObject({
      edition_id: null,
      isbns: [],
      publisher: null,
    });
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
