import { describe, expect, it } from 'vitest';
import {
  cachedCoverPath,
  cachedCoverUrl,
  coverFillUrl,
  coverRef,
  parseCoverFillPath,
} from './cover.ts';

const SUPABASE = 'https://abc.supabase.co/';

describe('cover cache', () => {
  it('picks the cover id, then the saved Open Library URL, then the ISBN', () => {
    expect(coverRef({ coverId: 12, isbn: '9782070612758' })).toEqual({ kind: 'id', value: 12 });
    expect(coverRef({ uri: 'https://covers.openlibrary.org/b/id/345-M.jpg' })).toEqual({
      kind: 'id',
      value: 345,
    });
    expect(coverRef({ uri: 'https://example.com/x.jpg', isbn: '2-07-061275-9' })).toEqual({
      kind: 'isbn',
      value: '9782070612758',
    });
    expect(coverRef({ coverId: -1, isbn: '123' })).toBeNull();
    expect(coverRef({ uri: 'household/1/cover.jpg' })).toBeNull();
  });

  it('builds the bucket and function URLs', () => {
    const ref = { kind: 'isbn', value: '9782070612758' } as const;
    expect(cachedCoverPath(ref, 'M')).toBe('isbn/9782070612758-M.jpg');
    expect(cachedCoverUrl(SUPABASE, ref, 'L')).toBe(
      'https://abc.supabase.co/storage/v1/object/public/catalogue-covers/isbn/9782070612758-L.jpg',
    );
    expect(coverFillUrl(SUPABASE, { kind: 'id', value: 7 }, 'M')).toBe(
      'https://abc.supabase.co/functions/v1/cover/id/7/M',
    );
  });

  it('parses only valid function paths', () => {
    expect(parseCoverFillPath('/cover/id/12345/M')).toEqual({
      ref: { kind: 'id', value: 12345 },
      size: 'M',
    });
    expect(parseCoverFillPath('/functions/v1/cover/isbn/9782070612758/L')).toEqual({
      ref: { kind: 'isbn', value: '9782070612758' },
      size: 'L',
    });
    expect(parseCoverFillPath('/cover/isbn/9782070612759/M')).toBeNull(); // bad check digit
    expect(parseCoverFillPath('/cover/isbn/2070612759/M')).toBeNull(); // ISBN-10: not canonical
    expect(parseCoverFillPath('/cover/id/0/M')).toBeNull();
    expect(parseCoverFillPath('/cover/id/12/S')).toBeNull();
    expect(parseCoverFillPath('/cover/id/12/M/../x')).toBeNull();
  });
});
