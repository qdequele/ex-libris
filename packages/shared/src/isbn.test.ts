import { describe, expect, it } from 'vitest';
import { normalizeIsbn } from './isbn.ts';

describe('normalizeIsbn', () => {
  it('keeps a valid ISBN-13 and strips separators', () => {
    expect(normalizeIsbn('978-2-07-061275-8')).toBe('9782070612758');
    expect(normalizeIsbn('978 2 07 061275 8')).toBe('9782070612758');
  });

  it('converts an ISBN-10 to ISBN-13', () => {
    expect(normalizeIsbn('2070612759')).toBe('9782070612758');
    expect(normalizeIsbn('0-306-40615-2')).toBe('9780306406157');
  });

  it('accepts an X check digit in either case', () => {
    expect(normalizeIsbn('080442957X')).toBe('9780804429573');
    expect(normalizeIsbn('080442957x')).toBe('9780804429573');
  });

  it('rejects wrong check digits and non-ISBN input', () => {
    expect(normalizeIsbn('9782070612759')).toBeNull();
    expect(normalizeIsbn('2070612758')).toBeNull();
    expect(normalizeIsbn('4006381333931')).toBeNull(); // a valid EAN-13 that is not a book
    expect(normalizeIsbn('petit prince')).toBeNull();
    expect(normalizeIsbn('')).toBeNull();
  });
});
