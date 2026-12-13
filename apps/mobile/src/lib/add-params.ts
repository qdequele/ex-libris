import { WORK_ID_REGEX, coverUrl, type BookHit, type IsbnLookupResponse } from '@exlibris/shared';
import { z } from 'zod';

import type { CatalogueBookInput } from './copies';

/**
 * Route params of the add-confirmation sheet. Route params are strings, so the book travels as
 * one JSON param, validated on arrival.
 */
const ConfirmBookSchema = z.object({
  olWorkId: z.string().regex(WORK_ID_REGEX),
  olEditionId: z
    .string()
    .regex(/^OL\d+M$/)
    .nullable(),
  isbn: z
    .string()
    .regex(/^97[89]\d{10}$/)
    .nullable(),
  title: z.string().min(1),
  authors: z.array(z.string()),
  coverUrl: z.string().nullable(),
});

export type ConfirmVia = 'search' | 'isbn';

export function bookFromHit(hit: BookHit): CatalogueBookInput {
  return {
    kind: 'catalogue',
    olWorkId: hit.id,
    // The edition found: the copy keeps its own title, cover and ISBN.
    olEditionId: hit.edition_id,
    isbn: hit.isbns[0] ?? null,
    title: hit.title,
    authors: hit.authors,
    coverUrl: coverUrl(hit.cover_id, 'M'),
  };
}

/** The catalogue book of an ISBN lookup, or null when the ISBN maps to no catalogue work. */
export function bookFromLookup(lookup: IsbnLookupResponse): CatalogueBookInput | null {
  if (!lookup.book) return null;
  return {
    kind: 'catalogue',
    olWorkId: lookup.book.id,
    olEditionId: lookup.editionId,
    isbn: lookup.isbn,
    title: lookup.book.title,
    authors: lookup.book.authors,
    coverUrl: lookup.metadata?.coverUrl ?? coverUrl(lookup.book.cover_id, 'M'),
  };
}

export function encodeConfirmBook(book: CatalogueBookInput): string {
  const { kind: _kind, ...rest } = book;
  return JSON.stringify(rest);
}

export function decodeConfirmBook(param: string | undefined): CatalogueBookInput | null {
  if (!param) return null;
  try {
    const parsed = ConfirmBookSchema.safeParse(JSON.parse(param));
    return parsed.success ? { kind: 'catalogue', ...parsed.data } : null;
  } catch {
    return null;
  }
}
