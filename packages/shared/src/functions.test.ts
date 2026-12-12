import { describe, expect, it } from 'vitest';
import {
  FunctionErrorSchema,
  IsbnLookupRequestSchema,
  IsbnLookupResponseSchema,
  SearchTokenResponseSchema,
  SyncLibraryRequestSchema,
  SyncLibraryResponseSchema,
} from './functions.ts';

describe('function contracts', () => {
  it('parses a search-token response', () => {
    const response = {
      token: 'a.b.c',
      url: 'http://localhost:7711',
      expiresAt: '2026-12-11T15:00:00.000Z',
      indexes: {
        books: 'exlibris_books',
        library: 'exlibris_library',
        editions: 'exlibris_editions',
      },
      householdIds: ['0b9e6a4c-2f0e-4a8d-8c55-3d1f2b7e9a01'],
    };
    expect(SearchTokenResponseSchema.parse(response)).toEqual(response);
  });

  it('parses isbn-lookup requests and responses', () => {
    expect(IsbnLookupRequestSchema.safeParse({ isbn: '978-2-07-036002-4' }).success).toBe(true);
    expect(IsbnLookupRequestSchema.safeParse({}).success).toBe(false);
    const none = {
      isbn: '9782070360024',
      source: 'none',
      book: null,
      editionId: null,
      metadata: null,
    };
    expect(IsbnLookupResponseSchema.parse(none)).toEqual(none);
    expect(IsbnLookupResponseSchema.safeParse({ ...none, source: 'amazon' }).success).toBe(false);
  });

  it('parses sync-library requests and responses', () => {
    expect(SyncLibraryRequestSchema.parse({})).toEqual({});
    expect(SyncLibraryRequestSchema.safeParse({ wait: 'yes' }).success).toBe(false);
    const result = { upserted: 2, deleted: 1, pending: 0, timedOut: false };
    expect(SyncLibraryResponseSchema.parse(result)).toEqual(result);
  });

  it('parses the error envelope', () => {
    const error = { error: { code: 'unauthorized', message: 'Missing token' } };
    expect(FunctionErrorSchema.parse(error)).toEqual(error);
    expect(FunctionErrorSchema.safeParse({ error: { code: 'teapot', message: '' } }).success).toBe(
      false,
    );
  });
});
