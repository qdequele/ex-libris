import { describe, expect, it } from 'vitest';
import {
  authorConsistent,
  compareTitles,
  editDistance,
  normalizeText,
  normalizeTitle,
  tokenSimilarity,
} from './scan-text.ts';

describe('normalisation', () => {
  it('lowercases, strips accents and punctuation', () => {
    expect(normalizeText("L'Étranger — Œuvres!")).toBe('l etranger oeuvres');
  });

  it('removes a leading article and extracts the volume', () => {
    expect(normalizeTitle('Les Misérables, T.1')).toEqual({ tokens: ['miserables'], volume: 1 });
    expect(normalizeTitle('Le Comte de Monte-Cristo [2/2]').volume).toBe(2);
    expect(normalizeTitle('Harry Potter, tome 3').volume).toBe(3);
    expect(normalizeTitle('Dune #2').volume).toBe(2);
    expect(normalizeTitle('1984')).toEqual({ tokens: ['1984'], volume: null });
    expect(normalizeTitle('VAGABOND 22')).toEqual({ tokens: ['vagabond'], volume: 22 });
    expect(normalizeTitle('Les Saisons 2025').volume).toBeNull();
    expect(normalizeTitle('The Hobbit').tokens).toEqual(['hobbit']);
  });
});

describe('fuzzy comparison', () => {
  it('measures edit distance with transpositions', () => {
    expect(editDistance('noir', 'nior')).toBe(1);
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('abc', 'xyz', 1)).toBe(2);
  });

  it('tolerates reading errors on long words only', () => {
    expect(tokenSimilarity(['rouge', 'noir'], ['rouge', 'nior'])).toBe(1);
    expect(tokenSimilarity(['un'], ['on'])).toBe(0);
  });

  it('compares titles with subtitles on either side', () => {
    expect(compareTitles('Sapiens', 'Sapiens', 'A Brief History of Humankind').similarity).toBe(1);
    expect(compareTitles('Sapiens: une brève histoire', 'Sapiens').similarity).toBe(1);
    expect(compareTitles('Le Petit Prince', 'Le petit chose').similarity).toBeLessThan(0.7);
    expect(
      compareTitles('La liste de Freud', 'La liste de Freud (French Edition)').similarity,
    ).toBe(1);
    expect(
      compareTitles('Le chic parisien', 'chic parisien (le) (COUTURE MADE IN FRANCE)').similarity,
    ).toBe(1);
  });
});

describe('authorConsistent', () => {
  it('matches surnames, initials and glued names', () => {
    expect(authorConsistent('J.K. Rowling', ['J. K. Rowling'])).toBe(true);
    expect(authorConsistent('A. de Saint-Exupéry', ['Antoine de Saint-Exupéry'])).toBe(true);
    expect(authorConsistent('SAINTEXUPERY', ['Antoine de Saint-Exupéry'])).toBe(true);
    expect(authorConsistent('Stendhal', ['Stenghal'])).toBe(true);
  });

  it('flags a wrong author and ignores nothing read', () => {
    expect(authorConsistent('Victor Hugo', ['Albert Camus'])).toBe(false);
    expect(authorConsistent(null, ['Albert Camus'])).toBeNull();
    expect(authorConsistent('J. K.', ['J. K. Rowling'])).toBeNull();
  });

  it('cannot compare a work with no author or with names in another script', () => {
    expect(authorConsistent('Goliarda Sapienza', [])).toBeNull();
    expect(authorConsistent('TAKEHIKO INOUE', ['井上雄彦'])).toBeNull();
    expect(authorConsistent('Takehiko Inoue', ['井上雄彦', 'Takehiko Inoue'])).toBe(true);
    expect(authorConsistent('Victor Hugo', ['井上雄彦', 'Albert Camus'])).toBe(false);
    expect(authorConsistent('Лев Толстой', ['Лев Толстой'])).toBe(true);
  });
});
