import { describe, expect, it } from 'vitest';

import { toLibraryItem, uniqueByCopy, withOwnReads, type LibraryHit } from './library-docs';

const lenderDoc: LibraryHit = {
  id: '11111111-1111-1111-1111-111111111111',
  household_id: '22222222-2222-2222-2222-222222222222',
  work_key: 'ol:OL1W',
  ol_work_id: 'OL1W',
  isbn: null,
  title: 'Candide',
  authors: ['Voltaire'],
  cover_url: null,
  status: 'lent_out',
  location: 'Salon',
  added_via: 'manual',
  created_at: 1,
  read_by: ['lender-member'],
  reading_by: [],
  to_read_by: [],
  rating_avg: 4,
  borrower_name: 'Camille',
  loan_id: '33333333-3333-3333-3333-333333333333',
  borrower_household_id: '44444444-4444-4444-4444-444444444444',
};

// The borrower's own document: its own id, the copy in `copy_id`, no lender-only fields.
const { household_id: _h, location: _l, read_by: _r, rating_avg: _a, ...rest } = lenderDoc;
const borrowerDoc: LibraryHit = {
  ...rest,
  id: '55555555-5555-5555-5555-555555555555',
  copy_id: lenderDoc.id,
};

describe('library documents of both shapes', () => {
  it('takes the copy id from copy_id, else from id', () => {
    expect(toLibraryItem(lenderDoc).copy_id).toBe(lenderDoc.id);
    expect(toLibraryItem(borrowerDoc).copy_id).toBe(lenderDoc.id);
  });

  it('fills what the borrower document leaves out', () => {
    const item = toLibraryItem(borrowerDoc);
    expect(item.household_id).toBeNull();
    expect(item.location).toBeNull();
    expect(item.read_by).toEqual([]);
    expect(item.reading_by).toEqual([]);
    expect(item.to_read_by).toEqual([]);
    expect(item.rating_avg).toBeNull();
  });

  it('keeps one item per copy, the borrower document first', () => {
    expect(uniqueByCopy([lenderDoc, borrowerDoc]).map((item) => item.id)).toEqual([borrowerDoc.id]);
    expect(uniqueByCopy([borrowerDoc, lenderDoc]).map((item) => item.id)).toEqual([borrowerDoc.id]);
    expect(uniqueByCopy([lenderDoc])).toHaveLength(1);
  });

  it("replaces the lender's reads with the library's own", () => {
    const item = withOwnReads(toLibraryItem(lenderDoc), [
      { member_id: 'me', work_key: 'ol:OL1W', status: 'reading', finished_at: null },
      { member_id: 'me', work_key: 'ol:OL2W', status: 'read', finished_at: null },
    ]);
    expect(item.read_by).toEqual([]);
    expect(item.reading_by).toEqual(['me']);
  });
});
