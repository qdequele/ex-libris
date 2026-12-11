import {
  authorConsistent,
  compareTitles,
  type MatchStatus,
  type ScanCandidate,
} from '@exlibris/shared';
import type { AnnotatedBook } from './annotations.ts';

/** A catalogue work "is" an annotated book above this title similarity (and author consistent). */
export const SAME_BOOK_TITLE_SIMILARITY = 0.85;

/** What the pipeline produced for one detected book. */
export interface PredictedBook {
  rawTitle: string | null;
  rawAuthor: string | null;
  status: MatchStatus;
  unreadable: boolean;
  /** Matched: best first. Ambiguous: top 3. */
  candidates: ScanCandidate[];
}

export interface PhotoMetrics {
  annotated: number;
  detected: number;
  matched: number;
  matchedCorrect: number;
  ambiguous: number;
  ambiguousWithRight: number;
  notFound: number;
  unreadable: number;
  /** Annotated books found: matched to the right work, or ambiguous with it among the candidates. */
  found: number;
  /** Annotated books missed, for the report. */
  missed: string[];
  /** Matched items whose work is not on the photo. */
  wrong: { read: string | null; matched: string }[];
}

/** Whether a catalogue work is the annotated book. */
export function isSameBook(book: AnnotatedBook, work: ScanCandidate): boolean {
  if (book.workId) return book.workId === work.work_id;
  const title = compareTitles(book.title, work.title, work.subtitle).similarity;
  if (title < SAME_BOOK_TITLE_SIMILARITY) return false;
  return authorConsistent(book.author ?? null, work.authors) !== false;
}

/**
 * Scores the predictions of one photo against its annotation. Each annotated book is credited at
 * most once (greedy, matched items first).
 */
export function scorePhoto(
  annotated: readonly AnnotatedBook[],
  predicted: readonly PredictedBook[],
): PhotoMetrics {
  const credited = new Array<boolean>(annotated.length).fill(false);
  const metrics: PhotoMetrics = {
    annotated: annotated.length,
    detected: predicted.length,
    matched: 0,
    matchedCorrect: 0,
    ambiguous: 0,
    ambiguousWithRight: 0,
    notFound: 0,
    unreadable: 0,
    found: 0,
    missed: [],
    wrong: [],
  };
  const credit = (work: ScanCandidate): boolean => {
    const index = annotated.findIndex((book, i) => !credited[i] && isSameBook(book, work));
    if (index < 0) return false;
    credited[index] = true;
    return true;
  };
  const order = [...predicted].sort((a, b) => rank(a) - rank(b));
  for (const item of order) {
    if (item.unreadable) metrics.unreadable++;
    if (item.status === 'matched') {
      metrics.matched++;
      const work = item.candidates[0];
      if (work && credit(work)) metrics.matchedCorrect++;
      else if (work && annotated.some((book) => isSameBook(book, work))) {
        // The right book, already credited (a duplicate detection): not a wrong match.
        metrics.matchedCorrect++;
      } else metrics.wrong.push({ read: item.rawTitle, matched: work?.title ?? '?' });
    } else if (item.status === 'ambiguous') {
      metrics.ambiguous++;
      if (item.candidates.some((work) => credit(work))) metrics.ambiguousWithRight++;
    } else if (!item.unreadable) {
      metrics.notFound++;
    }
  }
  metrics.found = credited.filter(Boolean).length;
  metrics.missed = annotated.filter((_, i) => !credited[i]).map((book) => book.title);
  return metrics;
}

function rank(item: PredictedBook): number {
  return item.status === 'matched' ? 0 : item.status === 'ambiguous' ? 1 : 2;
}

export interface Totals extends Omit<PhotoMetrics, 'missed' | 'wrong'> {
  photos: number;
  /** found / annotated. */
  recall: number;
  /** matchedCorrect / matched (1 when nothing was matched). */
  precision: number;
}

export function totals(photos: readonly PhotoMetrics[]): Totals {
  const sum = (key: keyof Omit<PhotoMetrics, 'missed' | 'wrong'>) =>
    photos.reduce((total, photo) => total + photo[key], 0);
  const result = {
    photos: photos.length,
    annotated: sum('annotated'),
    detected: sum('detected'),
    matched: sum('matched'),
    matchedCorrect: sum('matchedCorrect'),
    ambiguous: sum('ambiguous'),
    ambiguousWithRight: sum('ambiguousWithRight'),
    notFound: sum('notFound'),
    unreadable: sum('unreadable'),
    found: sum('found'),
  };
  return {
    ...result,
    recall: result.annotated === 0 ? 0 : result.found / result.annotated,
    precision: result.matched === 0 ? 1 : result.matchedCorrect / result.matched,
  };
}

/** Targets of the brief (section 13). Not reached yet means: calibrate the thresholds. */
export const TARGET_RECALL = 0.85;
export const TARGET_PRECISION = 0.95;
