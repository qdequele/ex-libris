import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MATCH_THRESHOLDS,
  buildMatchQueries,
  classifyMatch,
  readWellOutsideCatalogue,
  type CatalogueHit,
} from './scan-matching.ts';

let next = 1;
function hit(
  title: string,
  authors: string[],
  score: number,
  extra: Partial<CatalogueHit> = {},
): CatalogueHit {
  return {
    id: `OL${next++}W`,
    title,
    subtitle: null,
    authors,
    cover_id: null,
    first_publish_year: null,
    editions_count: 10,
    _rankingScore: score,
    ...extra,
  };
}

describe('buildMatchQueries', () => {
  it('queries title + author and the title alone', () => {
    expect(buildMatchQueries({ title: 'Germinal', author: 'Zola' })).toEqual([
      'Germinal Zola',
      'Germinal',
    ]);
    expect(buildMatchQueries({ title: 'Germinal', author: null })).toEqual(['Germinal']);
    expect(buildMatchQueries({ title: null, author: 'Zola' })).toEqual([]);
  });
});

describe('classifyMatch', () => {
  it('matches despite accents and case', () => {
    const etranger = hit('L’étranger', ['Albert Camus'], 0.96, { editions_count: 471 });
    const result = classifyMatch({ title: "L'ETRANGER", author: 'Camus' }, [
      etranger,
      hit("L' étrange défaite", ['Marc Bloch'], 0.55),
    ]);
    expect(result).toMatchObject({ status: 'matched', workId: etranger.id });
    expect(result.candidates[0]).toMatchObject({ work_id: etranger.id, author_match: true });
  });

  it('matches a title read without its subtitle', () => {
    const sapiens = hit('Sapiens', ['Yuval Noah Harari'], 0.9, {
      subtitle: 'A Brief History of Humankind',
    });
    expect(classifyMatch({ title: 'Sapiens', author: 'Harari' }, [sapiens]).workId).toBe(
      sapiens.id,
    );
  });

  it('matches the right volume ("T.1")', () => {
    const tome1 = hit('Les Misérables, tome 1', ['Victor Hugo'], 0.92);
    const whole = hit('Les Misérables', ['Victor Hugo'], 0.49, { editions_count: 527 });
    const tome2 = hit('Les Misérables, tome 2', ['Victor Hugo'], 0.9);
    const result = classifyMatch({ title: 'Les Misérables T.1', author: 'Hugo' }, [
      whole,
      tome2,
      tome1,
    ]);
    expect(result).toMatchObject({ status: 'matched', workId: tome1.id });
  });

  it('accepts author initials', () => {
    const hp = hit("Harry Potter à l'école des sorciers", ['J. K. Rowling'], 0.95);
    expect(
      classifyMatch({ title: "Harry Potter a l'ecole des sorciers", author: 'J.K. Rowling' }, [hp])
        .status,
    ).toBe('matched');
  });

  it('does not match on a wrong author', () => {
    const work = hit('Germinal', ['Émile Zola'], 0.86);
    const result = classifyMatch({ title: 'Germinal', author: 'Victor Hugo' }, [work]);
    expect(result.status).toBe('ambiguous');
    expect(result.candidates.map((c) => c.work_id)).toEqual([work.id]);
  });

  it('treats duplicate works of the same book as one, keeping the most edited', () => {
    const main = hit('Madame Bovary', ['Gustave Flaubert'], 1, { editions_count: 1558 });
    const dup = hit('Madame Bovary - Illustrated Edition', ['Gustave Flaubert'], 1, {
      editions_count: 9,
    });
    const other = hit('Madame Bovary', ['James Lamar Roberts'], 1, { editions_count: 6 });
    const result = classifyMatch({ title: 'Madame Bovary', author: 'Flaubert' }, [
      dup,
      other,
      main,
    ]);
    expect(result).toMatchObject({ status: 'matched', workId: main.id });
  });

  it('matches a work whose catalogue author is in another script or missing', () => {
    const right = hit('Vagabond 22', ['井上雄彦'], 1);
    const result = classifyMatch({ title: 'VAGABOND 22', author: 'TAKEHIKO INOUE' }, [
      hit('Vagabond 2', ['井上雄彦'], 1),
      right,
      hit('Vagabond 23', ['井上雄彦'], 1),
    ]);
    expect(result).toMatchObject({ status: 'matched', workId: right.id });
    const alone = hit("L'Université de Rebibbia", [], 1);
    expect(
      classifyMatch({ title: "L'Université de Rebibbia", author: 'Goliarda Sapienza' }, [alone]),
    ).toMatchObject({ status: 'matched', workId: alone.id });
  });

  it('reads Roman volume numbers on the spine', () => {
    const omnibus = hit('Le Sorceleur - Livres 5 et 6', ['Andrzej Sapkowski'], 1);
    // Volume IV is not the volume 6 omnibus: no longer settled without a question.
    expect(
      classifyMatch({ title: 'Le Sorceleur IV', author: 'Andrzej Sapkowski' }, [omnibus]).status,
    ).not.toBe('matched');
    const second = hit('Le Sorceleur, tome II', ['Andrzej Sapkowski'], 1);
    const result = classifyMatch({ title: 'LE SORCELEUR II', author: 'SAPKOWSKI' }, [
      hit('Le Sorceleur, tome I', ['Andrzej Sapkowski'], 1),
      second,
      hit('Le Sorceleur, tome III', ['Andrzej Sapkowski'], 1),
    ]);
    expect(result).toMatchObject({ status: 'matched', workId: second.id });
  });

  it('takes an entry without author as a duplicate of the same title', () => {
    const main = hit('Méditer, jour après jour', ['Christophe André'], 1, { editions_count: 12 });
    const bare = hit('MEDITER JOUR APRES JOUR', [], 1, { editions_count: 1 });
    expect(
      classifyMatch({ title: 'Méditer, jour après jour', author: 'Christophe André' }, [
        bare,
        main,
      ]),
    ).toMatchObject({ status: 'matched', workId: main.id });
  });

  it('is ambiguous for a generic title without author', () => {
    const result = classifyMatch({ title: 'Poèmes', author: null }, [
      hit('Poèmes', ['Jean Genet'], 1),
      hit('Poèmes', ['Yves Bonnefoy'], 1),
      hit('Poèmes', ['Alain Grandbois'], 1),
      hit('Poèmes tragiques', ['Leconte de Lisle'], 0.99),
    ]);
    expect(result.status).toBe('ambiguous');
    expect(result.candidates).toHaveLength(3);
  });

  it('matches a typo when the author confirms', () => {
    const work = hit('Le rouge et le noir', ['Stendhal'], 0.67, { editions_count: 404 });
    const result = classifyMatch({ title: 'Le Rouge et le Nior', author: 'Stendhal' }, [
      work,
      hit('Rouge et le Noir', ['Stenghal'], 0.67),
    ]);
    expect(result).toMatchObject({ status: 'matched', workId: work.id });
  });

  it('finds nothing for a book outside the catalogue', () => {
    const result = classifyMatch(
      { title: 'Les Carnets de la rue Pastourelle', author: 'Hélène Vasseur' },
      [hit('Carnet de Scores Pour la Belote', ['Sottil Design'], 0.47)],
    );
    expect(result).toMatchObject({ status: 'not_found', workId: null, candidates: [] });
    expect(classifyMatch({ title: 'Anything', author: null }, []).status).toBe('not_found');
  });

  it('never matches an unreadable spine', () => {
    expect(
      classifyMatch({ title: null, author: 'Camus' }, [hit('L’étranger', ['Albert Camus'], 1)]),
    ).toMatchObject({
      status: 'not_found',
      reason: 'unreadable',
    });
  });

  it('takes other thresholds (evaluation sweep), the defaults otherwise', () => {
    const work = hit('Germinal', ['Émile Zola'], 0.6);
    const book = { title: 'Germinal', author: 'Zola' };
    expect(classifyMatch(book, [work]).status).toBe('matched');
    expect(
      classifyMatch(book, [work], { ...DEFAULT_MATCH_THRESHOLDS, minRankingScore: 0.7 }),
    ).toMatchObject({ status: 'ambiguous', reason: 'ranking score' });
  });
});

describe('readWellOutsideCatalogue', () => {
  const item = (
    raw_title: string | null,
    confidence: number | null,
    match_status = 'not_found',
  ) => ({
    match_status: match_status as 'not_found' | 'matched' | 'ambiguous',
    raw_title,
    confidence,
    unreadable: false,
  });

  it('keeps complete titles read confidently, only when not found', () => {
    expect(readWellOutsideCatalogue(item("L'Attrape-cœurs", 0.95))).toBe(true);
    expect(readWellOutsideCatalogue(item("L'Attrape-cœurs", 0.95, 'ambiguous'))).toBe(false);
    expect(readWellOutsideCatalogue(item("L'Attrape-cœurs", 0.6))).toBe(false);
    expect(readWellOutsideCatalogue(item("L'Attrape-cœurs", null))).toBe(false);
  });

  it('leaves out cut and tiny titles', () => {
    expect(readWellOutsideCatalogue(item('...ande Ro...', 0.9))).toBe(false);
    expect(readWellOutsideCatalogue(item('Dans Berlin en…', 0.9))).toBe(false);
    expect(readWellOutsideCatalogue(item('SE', 0.9))).toBe(false);
    expect(readWellOutsideCatalogue(item(null, 0.9))).toBe(false);
    expect(readWellOutsideCatalogue({ ...item('Rouages', 0.9), unreadable: true })).toBe(false);
  });
});
