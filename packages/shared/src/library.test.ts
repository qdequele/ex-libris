import { describe, expect, it } from 'vitest';
import {
  customWorkKey,
  householdFilter,
  LIBRARY_INDEX,
  libraryFilter,
  LIBRARY_SETTINGS,
  LibraryDocSchema,
  olWorkKey,
  parseWorkKey,
  WorkKeySchema,
  workKeyOf,
} from './library.ts';

const COPY_ID = '6f1c1b1e-6a4e-4a43-9a8e-0b3f5f0c9a11';
const HOUSEHOLD_ID = '0b9e6a4c-2f0e-4a8d-8c55-3d1f2b7e9a01';
const MEMBER_ID = '9a7d3c2b-1e0f-4d5c-8b6a-7f8e9d0c1b2a';

const doc = {
  id: COPY_ID,
  copy_id: COPY_ID,
  doc_kind: 'owner',
  household_id: HOUSEHOLD_ID,
  work_key: 'ol:OL45804W',
  ol_work_id: 'OL45804W',
  isbn: '9782070360024',
  title: "L'Étranger",
  authors: ['Albert Camus'],
  cover_url: null,
  status: 'home',
  location: 'Salon',
  added_via: 'isbn',
  created_at: 1_765_000_000,
  read_by: [MEMBER_ID],
  reading_by: [],
  to_read_by: [],
  rating_avg: 4.5,
  borrower_name: 'Paul',
  owner_library_name: 'Bibliothèque de Léa',
  loan_id: '3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  loan_type: 'loan',
  loan_status: 'active',
  lender_name: 'Léa',
  borrower_household_id: '4d2e3f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a',
  loan_started_at: 1_765_100_000,
  loan_due_date: '2027-01-15',
};

describe('work keys', () => {
  it('builds and parses catalogue and custom keys', () => {
    expect(olWorkKey('OL45804W')).toBe('ol:OL45804W');
    expect(customWorkKey(COPY_ID.toUpperCase())).toBe(`custom:${COPY_ID}`);
    expect(parseWorkKey('ol:OL45804W')).toEqual({ kind: 'ol', olWorkId: 'OL45804W' });
    expect(parseWorkKey(`custom:${COPY_ID}`)).toEqual({ kind: 'custom', customBookId: COPY_ID });
  });

  it('keys a work only the BnF describes like any catalogue work', () => {
    const id = 'BNFc9fa3d05037c9d7aW';
    expect(olWorkKey(id)).toBe(`ol:${id}`);
    expect(parseWorkKey(`ol:${id}`)).toEqual({ kind: 'ol', olWorkId: id });
    expect(workKeyOf({ ol_work_id: id, custom_book_id: null })).toBe(`ol:${id}`);
    expect(
      LibraryDocSchema.safeParse({ ...doc, work_key: `ol:${id}`, ol_work_id: id }).success,
    ).toBe(true);
  });

  it('rejects malformed keys like the database CHECK', () => {
    for (const key of [
      'OL45804W',
      'ol:OL45804M',
      'ol:45804W',
      'custom:not-a-uuid',
      'isbn:978',
      'BNFc9fa3d05037c9d7aW',
      'ol:BNFcb45293987g',
    ]) {
      expect(parseWorkKey(key)).toBeNull();
      expect(WorkKeySchema.safeParse(key).success).toBe(false);
    }
    expect(() => olWorkKey('OL1M')).toThrow();
    expect(() => customWorkKey('x')).toThrow();
  });

  it('derives the key of a copy from ol_work_id xor custom_book_id', () => {
    expect(workKeyOf({ ol_work_id: 'OL1W', custom_book_id: null })).toBe('ol:OL1W');
    expect(workKeyOf({ ol_work_id: null, custom_book_id: COPY_ID })).toBe(`custom:${COPY_ID}`);
    expect(() => workKeyOf({ ol_work_id: null, custom_book_id: null })).toThrow();
  });
});

describe('LibraryDocSchema', () => {
  it('accepts a document as built by library_documents()', () => {
    expect(LibraryDocSchema.parse(doc)).toEqual(doc);
  });

  it('accepts a document indexed before Phase 3 (no loan fields)', () => {
    const {
      owner_library_name: _a,
      loan_id: _b,
      loan_type: _c,
      loan_status: _d,
      lender_name: _e,
      borrower_household_id: _f,
      loan_started_at: _g,
      loan_due_date: _h,
      ...phase1
    } = doc;
    expect(LibraryDocSchema.safeParse({ ...phase1, borrower_name: null }).success).toBe(true);
  });

  it('accepts a borrower document (no lender-internal field)', () => {
    const {
      household_id: _a,
      location: _b,
      read_by: _c,
      reading_by: _d,
      to_read_by: _e,
      rating_avg: _f,
      borrower_name: _g,
      ...shared
    } = doc;
    const borrower = {
      ...shared,
      id: shared.loan_id,
      doc_kind: 'borrower',
      added_via: 'loan_in',
    };
    expect(LibraryDocSchema.parse(borrower)).toEqual(borrower);
    expect(LibraryDocSchema.safeParse({ ...borrower, doc_kind: 'lender' }).success).toBe(false);
  });

  it('accepts a custom book (no catalogue work)', () => {
    const custom = { ...doc, work_key: `custom:${COPY_ID}`, ol_work_id: null, rating_avg: null };
    expect(LibraryDocSchema.safeParse(custom).success).toBe(true);
  });

  it('rejects unknown statuses and non-integer timestamps', () => {
    expect(LibraryDocSchema.safeParse({ ...doc, status: 'lost' }).success).toBe(false);
    expect(LibraryDocSchema.safeParse({ ...doc, created_at: 1.5 }).success).toBe(false);
    expect(LibraryDocSchema.safeParse({ ...doc, read_by: ['someone'] }).success).toBe(false);
  });
});

describe('library index settings', () => {
  it('matches the briefed contract', () => {
    expect(LIBRARY_INDEX).toBe('exlibris_library');
    expect(LIBRARY_SETTINGS.searchableAttributes).toEqual(['title', 'authors', 'isbn', 'location']);
    expect([...LIBRARY_SETTINGS.filterableAttributes].sort()).toEqual(
      [
        'borrower_household_id',
        'copy_id',
        'doc_kind',
        'household_id',
        'isbn',
        'loan_status',
        'loan_type',
        'location',
        'ol_work_id',
        'read_by',
        'reading_by',
        'status',
        'to_read_by',
        'work_key',
      ].sort(),
    );
    expect(LIBRARY_SETTINGS.sortableAttributes).toEqual(['created_at', 'title', 'loan_started_at']);
  });

  it('only filters on document fields', () => {
    const fields = Object.keys(doc);
    for (const attribute of [
      ...LIBRARY_SETTINGS.searchableAttributes,
      ...LIBRARY_SETTINGS.filterableAttributes,
      ...LIBRARY_SETTINGS.sortableAttributes,
    ]) {
      expect(fields).toContain(attribute);
    }
  });
});

describe('householdFilter', () => {
  it('restricts to the given households', () => {
    expect(householdFilter([HOUSEHOLD_ID])).toBe(`household_id IN ["${HOUSEHOLD_ID}"]`);
    expect(householdFilter(['a', 'b'])).toBe('household_id IN ["a", "b"]');
  });

  it('matches nothing without households', () => {
    expect(householdFilter([])).toBe('household_id = "00000000-0000-0000-0000-000000000000"');
  });
});

describe('libraryFilter', () => {
  it('adds the copies lent to the given households', () => {
    expect(libraryFilter(['a', 'b'])).toBe(
      'household_id IN ["a", "b"] OR borrower_household_id IN ["a", "b"]',
    );
  });

  it('matches nothing without households', () => {
    expect(libraryFilter([])).toBe(householdFilter([]));
  });
});
