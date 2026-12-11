import { describe, expect, it } from 'vitest';

import { isbnInputState, parseAuthors, sanitizeIsbnInput } from './isbn-input';

describe('sanitizeIsbnInput', () => {
  it('keeps digits, X, hyphens and spaces', () => {
    expect(sanitizeIsbnInput('isbn: 978-2-07-0x')).toBe('978-2-07-0X');
  });
});

describe('isbnInputState', () => {
  it('accepts an ISBN-13 with hyphens', () => {
    expect(isbnInputState('978-2-07-061275-8')).toEqual({ kind: 'valid', isbn: '9782070612758' });
  });

  it('converts an ISBN-10', () => {
    expect(isbnInputState('2 07 061275 9')).toEqual({ kind: 'valid', isbn: '9782070612758' });
  });

  it('is empty, incomplete or invalid', () => {
    expect(isbnInputState('  ')).toEqual({ kind: 'empty' });
    expect(isbnInputState('978207')).toEqual({ kind: 'incomplete' });
    expect(isbnInputState('9782070612759')).toEqual({ kind: 'invalid' });
    expect(isbnInputState('20X')).toEqual({ kind: 'invalid' });
  });
});

describe('parseAuthors', () => {
  it('splits, trims and drops duplicates', () => {
    expect(parseAuthors('Albert  Camus, albert camus; Simone de Beauvoir\n')).toEqual([
      'Albert Camus',
      'Simone de Beauvoir',
    ]);
    expect(parseAuthors('  ')).toEqual([]);
  });
});
