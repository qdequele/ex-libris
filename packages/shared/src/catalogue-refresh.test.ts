import { describe, expect, it } from 'vitest';
import type { BookDoc } from './book.ts';
import { decideCustomBook, pickCover, type SuggestionHit } from './catalogue-refresh.ts';

const edition = (overrides: Partial<BookDoc>): BookDoc => ({
  key: 'OL1M',
  id: 'OL1W',
  edition_id: 'OL1M',
  title: 'Germinal',
  subtitle: null,
  authors: ['Émile Zola'],
  first_publish_year: 1885,
  publish_year: 1978,
  languages: ['fre'],
  isbns: ['9782070360024'],
  publisher: 'Gallimard',
  editions_count: 300,
  cover_id: 42,
  edition_score: 1,
  popularity: 0.9,
  thema: ['FB'],
  dewey: '843.8',
  lcc: 'PQ2521',
  ...overrides,
});

const hit = (title: string, authors: string[], score: number, id: string): SuggestionHit => ({
  id,
  title,
  subtitle: null,
  authors,
  cover_id: 7,
  first_publish_year: null,
  editions_count: 40,
  edition_id: `${id.slice(0, -1)}M`,
  isbns: [],
  _rankingScore: score,
});

describe('pickCover', () => {
  it('prefers the edition of the copy, then the first edition with a cover', () => {
    const editions = [
      { edition_id: 'OL1M', isbns: ['111'], cover_id: null },
      { edition_id: 'OL2M', isbns: ['222'], cover_id: 20 },
      { edition_id: 'OL3M', isbns: ['333'], cover_id: 30 },
    ];
    expect(pickCover(editions, '333')).toBe('https://covers.openlibrary.org/b/id/30-M.jpg');
    expect(pickCover(editions, '111')).toBe('https://covers.openlibrary.org/b/id/20-M.jpg');
    expect(pickCover(editions, null)).toBe('https://covers.openlibrary.org/b/id/20-M.jpg');
  });

  it('gives nothing when no edition has a cover', () => {
    expect(pickCover([{ edition_id: 'OL1M', isbns: [], cover_id: null }], null)).toBeNull();
    expect(pickCover([], '111')).toBeNull();
  });
});

describe('decideCustomBook', () => {
  const copy = { isbn: '9782070360024', title: 'Germinal', authors: ['Zola'] };

  it('links a book whose ISBN is in the catalogue', () => {
    expect(decideCustomBook(copy, edition({}), [])).toEqual({
      action: 'link',
      target: {
        olWorkId: 'OL1W',
        olEditionId: 'OL1M',
        isbn: '9782070360024',
        title: 'Germinal',
        authors: ['Émile Zola'],
        coverUrl: 'https://covers.openlibrary.org/b/id/42-M.jpg',
      },
    });
  });

  it('suggests a clear title and author match', () => {
    const decision = decideCustomBook({ ...copy, isbn: null }, null, [
      hit('Germinal', ['Émile Zola'], 0.95, 'OL5W'),
      hit('Germinal et autres textes', ['Jean Dupont'], 0.4, 'OL6W'),
    ]);
    expect(decision.action).toBe('suggest');
    if (decision.action !== 'suggest') return;
    expect(decision.target).toMatchObject({ olWorkId: 'OL5W', olEditionId: 'OL5M', isbn: null });
  });

  it('suggests nothing without an author, even for an exact title', () => {
    const decision = decideCustomBook({ isbn: null, title: 'Germinal', authors: [] }, null, [
      hit('Germinal', ['Émile Zola'], 0.99, 'OL5W'),
    ]);
    expect(decision).toEqual({ action: 'none', reason: 'no author' });
  });

  it('suggests nothing when the author does not match', () => {
    const decision = decideCustomBook(
      { isbn: null, title: 'Germinal', authors: ['Victor Hugo'] },
      null,
      [hit('Germinal', ['Émile Zola'], 0.9, 'OL5W')],
    );
    expect(decision.action).toBe('none');
  });

  it('suggests nothing when nothing comes close', () => {
    expect(decideCustomBook({ ...copy, isbn: null }, null, []).action).toBe('none');
  });
});
