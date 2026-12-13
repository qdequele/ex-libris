import type { ScanCandidate } from '@exlibris/shared';
import { describe, expect, it } from 'vitest';
import { isSameBook, scorePhoto, totals, type PredictedBook } from './metrics.ts';

function work(title: string, authors: string[], id = 'OL1W'): ScanCandidate {
  return {
    work_id: id,
    title,
    subtitle: null,
    authors,
    cover_id: null,
    first_publish_year: null,
    editions_count: 1,
    score: 0.9,
    title_similarity: 1,
    author_match: true,
  };
}

function predicted(
  status: PredictedBook['status'],
  candidates: ScanCandidate[],
  rawTitle: string | null = 'x',
): PredictedBook {
  return { rawTitle, rawAuthor: null, status, unreadable: rawTitle === null, candidates };
}

const ANNOTATED = [
  { title: 'Germinal', author: 'Émile Zola' },
  { title: "L'Étranger", author: 'Albert Camus' },
  { title: 'Poèmes', author: 'Yves Bonnefoy' },
  { title: 'Carnets de famille', author: null },
];

describe('isSameBook', () => {
  it('compares titles and authors, or work ids when annotated', () => {
    expect(
      isSameBook({ title: 'Germinal', author: 'Zola' }, work('Germinal', ['Émile Zola'])),
    ).toBe(true);
    expect(
      isSameBook({ title: 'Germinal', author: 'Hugo' }, work('Germinal', ['Émile Zola'])),
    ).toBe(false);
    expect(isSameBook({ title: 'Nana', author: 'Zola' }, work('Germinal', ['Émile Zola']))).toBe(
      false,
    );
    expect(isSameBook({ title: 'Anything', workId: 'OL7W' }, work('Germinal', [], 'OL7W'))).toBe(
      true,
    );
  });

  it('accepts another title of the book (original, translation)', () => {
    const book = {
      title: "L'Attrape-cœurs",
      author: 'J. D. Salinger',
      otherTitles: ['The Catcher in the Rye'],
    };
    expect(isSameBook(book, work('The Catcher in the Rye', ['J. D. Salinger']))).toBe(true);
    expect(isSameBook(book, work('The Catcher in the Rye', ['Someone Else']))).toBe(false);
  });
});

describe('scorePhoto', () => {
  it('counts recall, precision and the other outcomes', () => {
    const metrics = scorePhoto(ANNOTATED, [
      predicted('matched', [work('Germinal', ['Émile Zola'])]),
      predicted('matched', [work('Germinal', ['Émile Zola'])]), // duplicate detection: not wrong
      predicted('matched', [work('La Peste', ['Albert Camus'])]), // wrong
      predicted('ambiguous', [work('Poèmes', ['Jean Genet']), work('Poèmes', ['Yves Bonnefoy'])]),
      predicted('not_found', []),
      predicted('not_found', [], null),
    ]);
    expect(metrics).toMatchObject({
      annotated: 4,
      detected: 6,
      matched: 3,
      matchedCorrect: 2,
      ambiguous: 1,
      ambiguousWithRight: 1,
      notFound: 1,
      unreadable: 1,
      found: 2,
    });
    expect(metrics.missed).toEqual(["L'Étranger", 'Carnets de famille']);
    expect(metrics.wrong).toMatchObject([{ read: 'x', matched: 'La Peste' }]);
  });

  it('sums photos into recall and precision', () => {
    const a = scorePhoto(ANNOTATED, [predicted('matched', [work('Germinal', ['Émile Zola'])])]);
    const b = scorePhoto(
      [{ title: 'Candide', author: 'Voltaire' }],
      [predicted('matched', [work('Candide', ['Voltaire'])])],
    );
    const total = totals([a, b]);
    expect(total.recall).toBeCloseTo(2 / 5);
    expect(total.precision).toBe(1);
    expect(totals([scorePhoto(ANNOTATED, [])]).precision).toBe(1);
  });

  it('separates the books the catalogue holds from the others', () => {
    const metrics = scorePhoto(
      ANNOTATED,
      [predicted('matched', [work('Germinal', ['Émile Zola'])])],
      [true, true, true, false],
    );
    expect(metrics).toMatchObject({ annotatedInCatalogue: 3, foundInCatalogue: 1 });
    expect(metrics.missedInCatalogue).toEqual(["L'Étranger", 'Poèmes']);
    const total = totals([metrics]);
    expect(total.recall).toBeCloseTo(1 / 4);
    expect(total.recallInCatalogue).toBeCloseTo(1 / 3);
    expect(total.autoMatched).toBeCloseTo(1 / 4);
  });
});

describe('personal books read outside the catalogue', () => {
  const reading = (rawTitle: string, confidence: number): PredictedBook => ({
    rawTitle,
    rawAuthor: null,
    status: 'not_found',
    unreadable: false,
    confidence,
    candidates: [],
  });

  it('credits a clear reading of a book the catalogue lacks, not a vague or foreign one', () => {
    const metrics = scorePhoto(
      [{ title: "L'Attrape-cœurs" }, { title: 'La Nuit des temps' }],
      [reading("L'Attrape-cœurs", 0.95), reading('GRAND FORMAT', 0.8), reading('La Nuit des', 0.4)],
      [false, false],
    );
    expect(metrics).toMatchObject({ personal: 2, personalCorrect: 1, found: 1 });
    expect(metrics.wrongPersonal).toEqual(['GRAND FORMAT']);
    const total = totals([metrics]);
    expect(total.settled).toBe(0.5);
    expect(total.personalPrecision).toBe(0.5);
    expect(total.autoMatched).toBe(0);
  });
});
