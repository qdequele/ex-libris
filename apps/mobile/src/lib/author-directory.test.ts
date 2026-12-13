import { describe, expect, it } from 'vitest';

import {
  authorDirectory,
  authorKey,
  booksByAuthor,
  displayAuthorName,
  parseAuthorName,
} from './author-directory';

const book = (title: string, ...authors: string[]) => ({ title, authors });

describe('author names', () => {
  it('shows "Surname, Given" as "Given Surname", without dates', () => {
    expect(displayAuthorName('Miura, Kentarō')).toBe('Kentarō Miura');
    expect(displayAuthorName('  Victor   Hugo (1802-1885) ')).toBe('Victor Hugo');
    expect(displayAuthorName('Moebius')).toBe('Moebius');
  });

  it('gives one key to the spellings of one name', () => {
    expect(authorKey('J.K. Rowling')).toBe('jk rowling');
    expect(authorKey('J. K. Rowling')).toBe(authorKey('JK Rowling'));
    expect(authorKey('Émile Zola')).toBe(authorKey('emile ZOLA'));
    expect(authorKey('Rowling, J. K.')).toBe(authorKey('J.K. Rowling'));
    expect(authorKey('Jean Dupont')).not.toBe(authorKey('Jeanne Dupont'));
  });

  it('sorts on the surname, particles aside', () => {
    expect(parseAuthorName('Antoine de Saint-Exupéry')).toMatchObject({
      display: 'Antoine de Saint-Exupéry',
      sortKey: 'saint exupery antoine',
      letter: 'S',
    });
    expect(parseAuthorName('Jean d’Ormesson')?.letter).toBe('O');
    expect(parseAuthorName('Ursula K. Le Guin')?.letter).toBe('L');
    expect(parseAuthorName('Daphne Du Maurier')?.letter).toBe('D');
    expect(parseAuthorName('Kentarō Miura')?.letter).toBe('M');
    expect(parseAuthorName('Moebius')?.letter).toBe('M');
  });

  it('puts names in another script under #, and ignores empty names', () => {
    expect(parseAuthorName('井上雄彦')?.letter).toBe('#');
    expect(parseAuthorName('  ')).toBeNull();
    expect(parseAuthorName('(inconnu)')).toBeNull();
  });
});

describe('authorDirectory', () => {
  const library = [
    book('Premier roman', 'Antoine de Saint-Exupéry'),
    book('Second roman', 'Antoine de Saint-Exupery'),
    book('Harry Potter à l’école des sorciers', 'J.K. Rowling'),
    book('Harry Potter et la chambre des secrets', 'J. K. Rowling'),
    book('Blacksad, tome 10', 'Juan Díaz Canales', 'Juanjo Guarnido'),
    book('Blacksad, tome 2', 'Juan Díaz Canales', 'Juanjo Guarnido'),
    book('Vagabond 22', '井上雄彦'),
    book('Carnet de famille'),
    book('Les Misérables', 'Victor Hugo', 'Victor Hugo'),
  ];
  const directory = authorDirectory(library);

  it('lists each author once, in sections by letter, # last', () => {
    expect(directory.sections.map((section) => section.letter)).toEqual([
      'C',
      'G',
      'H',
      'R',
      'S',
      '#',
    ]);
    const names = directory.sections.flatMap((section) => section.authors.map((a) => a.display));
    expect(names).toEqual([
      'Juan Díaz Canales',
      'Juanjo Guarnido',
      'Victor Hugo',
      'J.K. Rowling',
      'Antoine de Saint-Exupéry',
      '井上雄彦',
    ]);
  });

  it('puts a book under each of its authors, once', () => {
    const guarnido = directory.sections
      .flatMap((section) => section.authors)
      .find((author) => author.display === 'Juanjo Guarnido');
    // Volumes in order: 2 before 10.
    expect(guarnido?.books.map((b) => b.title)).toEqual(['Blacksad, tome 2', 'Blacksad, tome 10']);
    const hugo = directory.sections
      .flatMap((s) => s.authors)
      .find((a) => a.display === 'Victor Hugo');
    expect(hugo?.books).toHaveLength(1);
  });

  it('keeps the books without author apart', () => {
    expect(directory.unknown.map((b) => b.title)).toEqual(['Carnet de famille']);
  });

  it('finds the books of one author whatever the spelling', () => {
    const key = authorKey('J. K. Rowling');
    expect(booksByAuthor(library, key)).toHaveLength(2);
    expect(
      booksByAuthor(library, authorKey('Antoine de Saint-Exupéry')).map((b) => b.title),
    ).toEqual(['Premier roman', 'Second roman']);
  });
});
