import { normalizeIsbn } from '@exlibris/shared';

/** State of an ISBN typed by hand (or prefilled from a scan). */
export type IsbnInputState =
  | { kind: 'empty' }
  /** Not enough characters yet to be an ISBN: no error shown while typing. */
  | { kind: 'incomplete' }
  | { kind: 'invalid' }
  | { kind: 'valid'; isbn: string };

const MAX_LENGTH = 17; // 13 digits and 4 hyphens

/** Keeps digits, X (check digit of an ISBN-10), hyphens and inner spaces; upper-cases x. */
export function sanitizeIsbnInput(text: string): string {
  return text
    .replace(/[^0-9xX\s-]/g, '')
    .replace(/^\s+/, '')
    .toUpperCase()
    .slice(0, MAX_LENGTH);
}

export function isbnInputState(text: string): IsbnInputState {
  const compact = text.replace(/[\s-]/g, '');
  if (compact === '') return { kind: 'empty' };
  if (/X./.test(compact)) return { kind: 'invalid' }; // X is only a final check digit
  const isbn = normalizeIsbn(compact);
  if (isbn !== null) return { kind: 'valid', isbn };
  // Ten characters may be the start of an ISBN-13; eleven and twelve always are.
  if (compact.length < 13 && !compact.endsWith('X')) return { kind: 'incomplete' };
  return { kind: 'invalid' };
}

/** Splits an "authors" field on commas, semicolons and new lines; trims and drops duplicates. */
export function parseAuthors(text: string): string[] {
  const seen = new Set<string>();
  const authors: string[] = [];
  for (const raw of text.split(/[,;\n]/)) {
    const author = raw.trim().replace(/\s+/g, ' ');
    const key = author.toLocaleLowerCase('fr-FR');
    if (author !== '' && !seen.has(key)) {
      seen.add(key);
      authors.push(author);
    }
  }
  return authors;
}
