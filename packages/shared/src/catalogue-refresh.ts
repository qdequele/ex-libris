import { coverUrl, type BookDoc } from './book.ts';
import { classifyMatch, type CatalogueHit } from './scan-matching.ts';

/**
 * Catalogue refresh (`refresh-catalogue` Edge Function, daily): books added before the catalogue
 * knew them, and covers the catalogue gained since. The decisions are here, the I/O in the
 * function.
 */

/** Copies checked per run. */
export const REFRESH_BATCH_SIZE = 200;
/** Days before a copy is checked again. */
export const REFRESH_INTERVAL_DAYS = 7;
/** Editions of a work read to find a cover. */
export const REFRESH_EDITIONS_LIMIT = 50;

/** A copy due for a check, as `catalogue_refresh_claim` returns it. */
export interface RefreshCopy {
  copy_id: string;
  ol_work_id: string | null;
  isbn: string | null;
  title: string;
  authors: string[];
  custom: boolean;
}

/** What an edition needs to give a cover. */
export type CoverEdition = Pick<BookDoc, 'edition_id' | 'isbns' | 'cover_id'>;

/**
 * Cover for a catalogue copy without one: its own edition (by ISBN) when that has a cover, else
 * the first edition with a cover in the index's order (French editions and editions with a cover
 * rank first). `null` when no edition of the work has one.
 */
export function pickCover(editions: readonly CoverEdition[], isbn: string | null): string | null {
  const withCover = editions.filter((edition) => edition.cover_id != null && edition.cover_id > 0);
  const own = isbn ? withCover.find((edition) => edition.isbns.includes(isbn)) : undefined;
  return coverUrl((own ?? withCover[0])?.cover_id ?? null);
}

/** The catalogue edition a custom book is linked to (or suggested). */
export interface CatalogueTarget {
  olWorkId: string;
  olEditionId: string | null;
  isbn: string | null;
  title: string;
  authors: string[];
  coverUrl: string | null;
}

export type CustomBookDecision =
  | { action: 'link'; target: CatalogueTarget }
  | { action: 'suggest'; target: CatalogueTarget; reason: string }
  | { action: 'none'; reason: string };

/** A title search hit, with what a suggestion needs. */
export type SuggestionHit = CatalogueHit & Partial<Pick<BookDoc, 'edition_id' | 'isbns'>>;

/**
 * A custom book against the catalogue:
 * - its ISBN is an edition of the catalogue: `link` (decided by the user, 2026-12-13);
 * - otherwise, with an author, a title search the shelf scan would call `matched`: `suggest`, a
 *   member confirms;
 * - otherwise `none`. Without an author a title alone is too weak, even for a suggestion.
 */
export function decideCustomBook(
  copy: Pick<RefreshCopy, 'isbn' | 'title' | 'authors'>,
  isbnEdition: BookDoc | null,
  titleHits: readonly SuggestionHit[],
): CustomBookDecision {
  if (isbnEdition) {
    return {
      action: 'link',
      target: {
        olWorkId: isbnEdition.id,
        olEditionId: isbnEdition.edition_id,
        isbn: copy.isbn,
        title: isbnEdition.title,
        authors: isbnEdition.authors,
        coverUrl: coverUrl(isbnEdition.cover_id),
      },
    };
  }
  const author = copy.authors.find((name) => name.trim() !== '') ?? null;
  if (!author) return { action: 'none', reason: 'no author' };
  const match = classifyMatch({ title: copy.title, author }, titleHits);
  if (match.status !== 'matched' || !match.workId) return { action: 'none', reason: match.reason };
  const hit = titleHits.find((candidate) => candidate.id === match.workId);
  if (!hit) return { action: 'none', reason: 'matched work not in hits' };
  return {
    action: 'suggest',
    reason: match.reason,
    target: {
      olWorkId: hit.id,
      olEditionId: hit.edition_id ?? null,
      isbn: hit.isbns?.[0] ?? null,
      title: hit.title,
      authors: hit.authors,
      coverUrl: coverUrl(hit.cover_id),
    },
  };
}

/** What a run did, in the function's answer and logs. */
export interface RefreshReport {
  checked: number;
  covers: number;
  linked: number;
  suggested: number;
  failed: number;
}
