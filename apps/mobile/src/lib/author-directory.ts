import { normalizeText, normalizeTitle } from '@exlibris/shared';

/**
 * The library as a directory of authors (GitHub issue #10): authors in alphabetical order of
 * their surname, each with their books. Pure, so the sorting rules are tested on their own.
 */

/** Lower-case particles that start a surname but are not sorted on: "Antoine de Saint-Exupéry". */
const SORT_SKIPPED_PARTICLES = new Set([
  'de',
  'du',
  'des',
  'van',
  'von',
  'der',
  'den',
  'di',
  'da',
  'del',
  'dos',
  'das',
  'ten',
  'ter',
  'zu',
]);

/** Capitalised prefixes that belong to the surname and are sorted on: "Ursula K. Le Guin". */
const SORTED_PREFIXES = new Set([
  'le',
  'la',
  'les',
  'de',
  'du',
  'des',
  'van',
  'von',
  'di',
  'da',
  'del',
  'mac',
]);

export type AuthorName = {
  /** Identifies one author across spellings: "J.K. Rowling" and "J. K. Rowling" share it. */
  key: string;
  /** The name as shown: "Prénom Nom" ("Miura, Kentarō" is shown "Kentarō Miura"). */
  display: string;
  /** Surname first, normalised: "saint exupery antoine". */
  sortKey: string;
  /** "A" to "Z", or "#" for a name that does not start with a Latin letter. */
  letter: string;
};

/** "Miura, Kentarō" → "Kentarō Miura"; dates in brackets and extra spaces are dropped. */
export function displayAuthorName(raw: string): string {
  let name = raw
    .replace(/\s*\([^)]*\)\s*$/u, '')
    .replace(/\s+/gu, ' ')
    .trim();
  const parts = name.split(',');
  if (parts.length === 2) {
    const [surname, given] = parts.map((part) => part.trim());
    if (surname && given) name = `${given} ${surname}`;
  }
  return name;
}

/** The grouping key: normalised, initials joined ("j k rowling" and "jk rowling" → "jk rowling"). */
export function authorKey(name: string): string {
  const tokens = normalizeText(displayAuthorName(name))
    .split(' ')
    .filter((token) => token !== '');
  const merged: string[] = [];
  let previousIsInitial = false;
  for (const token of tokens) {
    const initial = token.length === 1;
    if (initial && previousIsInitial && merged.length > 0) {
      merged[merged.length - 1] += token;
    } else {
      merged.push(token);
    }
    previousIsInitial = initial;
  }
  return merged.join(' ');
}

/** Index of the first word of the surname. */
function surnameStart(words: readonly string[]): number {
  for (let index = 1; index < words.length - 1; index += 1) {
    const word = words[index] ?? '';
    if (SORT_SKIPPED_PARTICLES.has(word) || /^d['’]/u.test(word)) return index;
  }
  const last = words.length - 1;
  const beforeLast = words[last - 1];
  if (
    last >= 2 &&
    beforeLast !== undefined &&
    beforeLast !== beforeLast.toLowerCase() &&
    SORTED_PREFIXES.has(beforeLast.toLowerCase())
  ) {
    return last - 1;
  }
  return Math.max(last, 0);
}

/** Splits an author's name into what the directory needs; null when nothing is left of it. */
export function parseAuthorName(raw: string): AuthorName | null {
  const display = displayAuthorName(raw);
  const key = authorKey(display);
  if (key === '') return null;
  const words = display.split(' ');
  const start = surnameStart(words);
  // Lower-case particles are skipped for sorting; "d’Ormesson" sorts on "Ormesson".
  const surname = words
    .slice(start)
    .filter((word) => !SORT_SKIPPED_PARTICLES.has(word))
    .map((word) => word.replace(/^d['’]/u, ''));
  const given = words.slice(0, start);
  const sortKey = [normalizeText(surname.join(' ')), normalizeText(given.join(' '))]
    .filter((part) => part !== '')
    .join(' ');
  const first = sortKey.charAt(0);
  return { key, display, sortKey, letter: /[a-z]/u.test(first) ? first.toUpperCase() : '#' };
}

export type DirectoryBook = { title: string; authors: readonly string[] };

export type AuthorEntry<T extends DirectoryBook> = AuthorName & { books: T[] };

export type AuthorSection<T extends DirectoryBook> = { letter: string; authors: AuthorEntry<T>[] };

export type AuthorDirectory<T extends DirectoryBook> = {
  sections: AuthorSection<T>[];
  /** Books without any author: "Auteur inconnu", at the end. */
  unknown: T[];
};

/** Books by title, volumes in order: "Tome 2" before "Tome 10". */
export function compareBooks(a: DirectoryBook, b: DirectoryBook): number {
  const left = normalizeTitle(a.title);
  const right = normalizeTitle(b.title);
  const byTitle = left.tokens.join(' ').localeCompare(right.tokens.join(' '), 'fr');
  if (byTitle !== 0) return byTitle;
  if (left.volume !== right.volume) return (left.volume ?? -1) - (right.volume ?? -1);
  return a.title.localeCompare(b.title, 'fr');
}

function compareAuthors(a: AuthorName, b: AuthorName): number {
  if (a.letter !== b.letter) {
    if (a.letter === '#') return 1;
    if (b.letter === '#') return -1;
  }
  return a.sortKey.localeCompare(b.sortKey, 'fr') || a.display.localeCompare(b.display, 'fr');
}

/** The authors of a book, once each (a book credited twice to one author counts once). */
export function authorsOf(book: DirectoryBook): AuthorName[] {
  const seen = new Map<string, AuthorName>();
  for (const raw of book.authors) {
    const name = parseAuthorName(raw);
    if (name && !seen.has(name.key)) seen.set(name.key, name);
  }
  return [...seen.values()];
}

/**
 * Groups books by author: a book with two authors (a writer and an artist) is under both. An
 * author's name is the spelling found most often; on a tie, the one with accents.
 */
export function authorDirectory<T extends DirectoryBook>(books: readonly T[]): AuthorDirectory<T> {
  const entries = new Map<
    string,
    { name: AuthorName; spellings: Map<string, number>; books: T[] }
  >();
  const unknown: T[] = [];
  for (const book of books) {
    const names = authorsOf(book);
    if (names.length === 0) {
      unknown.push(book);
      continue;
    }
    for (const name of names) {
      const entry = entries.get(name.key) ?? {
        name,
        spellings: new Map<string, number>(),
        books: [] as T[],
      };
      entry.spellings.set(name.display, (entry.spellings.get(name.display) ?? 0) + 1);
      entry.books.push(book);
      entries.set(name.key, entry);
    }
  }

  const authors: AuthorEntry<T>[] = [...entries.values()].map((entry) => {
    // Stable sort: on a full tie, the spelling seen first.
    const display = [...entry.spellings.entries()].sort(
      ([a, countA], [b, countB]) => countB - countA || accentCount(b) - accentCount(a),
    )[0]?.[0];
    const name = display ? (parseAuthorName(display) ?? entry.name) : entry.name;
    return { ...name, key: entry.name.key, books: [...entry.books].sort(compareBooks) };
  });
  authors.sort(compareAuthors);

  const sections: AuthorSection<T>[] = [];
  for (const author of authors) {
    const last = sections[sections.length - 1];
    if (last && last.letter === author.letter) last.authors.push(author);
    else sections.push({ letter: author.letter, authors: [author] });
  }
  return { sections, unknown: [...unknown].sort(compareBooks) };
}

function accentCount(value: string): number {
  return value.replace(/[\u0000-\u007f]/gu, '').length;
}

/** The books of one author (by `AuthorName.key`; `''`: no author), in directory order. */
export function booksByAuthor<T extends DirectoryBook>(books: readonly T[], key: string): T[] {
  return books
    .filter((book) => {
      const names = authorsOf(book);
      return key === '' ? names.length === 0 : names.some((name) => name.key === key);
    })
    .sort(compareBooks);
}
