import type { OwnedCopy, PhotoSearchBook, ScanCandidate } from '@exlibris/shared';

import { formatDate, strings } from '../strings';

/**
 * The "Je l'ai ?" answer for one book read on a photo (BRIEF §7). Pure.
 */
export type PhotoSearchAnswer =
  | { kind: 'unreadable' }
  /** A copy of the matched work is in one of the caller's households. */
  | { kind: 'owned'; work: ScanCandidate; copies: OwnedCopy[] }
  /** Matched, not in the library: "Non. Ajouter ?". */
  | { kind: 'not_owned'; work: ScanCandidate }
  /** Several close works: pick one (owned ones flagged). */
  | { kind: 'ambiguous'; candidates: ScanCandidate[]; ownedWorkIds: Set<string> }
  /** Read but not in the catalogue. */
  | { kind: 'not_found'; title: string; author: string | null };

export function photoSearchAnswer(book: PhotoSearchBook): PhotoSearchAnswer {
  if (book.unreadable || (book.title === null && book.matchStatus !== 'matched')) {
    return { kind: 'unreadable' };
  }
  if (book.matchStatus === 'matched') {
    const work = book.match ?? book.candidates[0];
    if (work) {
      const copies = book.copies.filter((copy) => copy.workId === work.work_id);
      return copies.length > 0 ? { kind: 'owned', work, copies } : { kind: 'not_owned', work };
    }
  }
  if (book.matchStatus === 'ambiguous' && book.candidates.length > 0) {
    return {
      kind: 'ambiguous',
      candidates: book.candidates,
      ownedWorkIds: new Set(book.copies.map((copy) => copy.workId)),
    };
  }
  return { kind: 'not_found', title: book.title ?? '', author: book.author };
}

/** "Oui, dans Salon, étagère 2" / "Oui, prêté à Paul depuis le 3 mars 2027" / … */
export function ownedCopyPhrase(copy: OwnedCopy): string {
  switch (copy.status) {
    case 'lent_out': {
      const since = copy.borrower ? formatDate(copy.borrower.since) : '';
      return copy.borrower && since !== ''
        ? strings.photoSearch.yesLent(copy.borrower.name, since)
        : strings.photoSearch.yesLentUnknown;
    }
    case 'given_away':
      return strings.photoSearch.given;
    case 'home':
      return copy.location ? strings.photoSearch.yesAt(copy.location) : strings.photoSearch.yesHome;
  }
}

/** The answers worth showing first: owned, then matched, then the rest; unreadable last. */
export function sortAnswers(answers: PhotoSearchAnswer[]): PhotoSearchAnswer[] {
  const rank: Record<PhotoSearchAnswer['kind'], number> = {
    owned: 0,
    not_owned: 1,
    ambiguous: 2,
    not_found: 3,
    unreadable: 4,
  };
  return [...answers].sort((a, b) => rank[a.kind] - rank[b.kind]);
}

/** Text read on the photo, for "Lu : …". */
export function readText(book: Pick<PhotoSearchBook, 'title' | 'author'>): string | null {
  if (!book.title) return null;
  return book.author ? `${book.title}, ${book.author}` : book.title;
}
