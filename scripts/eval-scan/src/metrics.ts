import {
  authorConsistent,
  compareTitles,
  readWellOutsideCatalogue,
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
  /** How sure the reading of the spine was (0..1), when known. */
  confidence?: number | null;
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
  /**
   * Not found, but read clearly enough to be added as a personal book without asking
   * (`readWellOutsideCatalogue`), and the ones that are a book of the photo.
   */
  personal: number;
  personalCorrect: number;
  /** Annotated books found: matched to the right work, or ambiguous with it among the candidates. */
  found: number;
  /** Annotated books the catalogue holds (the ones the scan can find at all). */
  annotatedInCatalogue: number;
  foundInCatalogue: number;
  /** Annotated books missed, for the report. */
  missed: string[];
  /** The missed books the catalogue holds: the scan's own misses. */
  missedInCatalogue: string[];
  /** Matched items whose work is not on the photo. */
  wrong: {
    read: string | null;
    readAuthor?: string | null;
    matched: string;
    workId?: string;
    authors?: string[];
  }[];
  /** Personal books added that are no book of the photo. */
  wrongPersonal: string[];
}

/** Whether a catalogue work is the annotated book. */
export function isSameBook(book: AnnotatedBook, work: ScanCandidate): boolean {
  if (book.workId) return book.workId === work.work_id;
  const title = Math.max(
    ...[book.title, ...(book.otherTitles ?? [])].map(
      (other) => compareTitles(other, work.title, work.subtitle).similarity,
    ),
  );
  if (title < SAME_BOOK_TITLE_SIMILARITY) return false;
  return authorConsistent(book.author ?? null, work.authors) !== false;
}

/** Whether a spine read outside the catalogue is the annotated book (title only: no work). */
export function isSameReading(book: AnnotatedBook, title: string): boolean {
  const similarity = Math.max(
    ...[book.title, ...(book.otherTitles ?? [])].map(
      (other) => compareTitles(other, title).similarity,
    ),
  );
  return similarity >= SAME_BOOK_TITLE_SIMILARITY;
}

/**
 * Scores the predictions of one photo against its annotation. Each annotated book is credited at
 * most once (greedy, matched items first).
 */
export function scorePhoto(
  annotated: readonly AnnotatedBook[],
  predicted: readonly PredictedBook[],
  /** Per annotated book, whether the catalogue holds it (default: all of them). */
  inCatalogue: readonly boolean[] = annotated.map(() => true),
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
    personal: 0,
    personalCorrect: 0,
    found: 0,
    annotatedInCatalogue: inCatalogue.filter(Boolean).length,
    foundInCatalogue: 0,
    missed: [],
    missedInCatalogue: [],
    wrong: [],
    wrongPersonal: [],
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
      } else {
        metrics.wrong.push({
          read: item.rawTitle,
          readAuthor: item.rawAuthor,
          matched: work?.title ?? '?',
          workId: work?.work_id,
          authors: work?.authors,
        });
      }
    } else if (item.status === 'ambiguous') {
      metrics.ambiguous++;
      if (item.candidates.some((work) => credit(work))) metrics.ambiguousWithRight++;
    } else if (!item.unreadable) {
      metrics.notFound++;
      const reading = {
        match_status: item.status,
        raw_title: item.rawTitle,
        confidence: item.confidence ?? null,
        unreadable: item.unreadable,
      };
      if (item.rawTitle && readWellOutsideCatalogue(reading)) {
        metrics.personal++;
        const title = item.rawTitle;
        const index = annotated.findIndex((book, i) => !credited[i] && isSameReading(book, title));
        if (index >= 0) {
          credited[index] = true;
          metrics.personalCorrect++;
        } else if (annotated.some((book) => isSameReading(book, title))) {
          metrics.personalCorrect++; // the same book seen twice
        } else {
          metrics.wrongPersonal.push(title);
        }
      }
    }
  }
  metrics.found = credited.filter(Boolean).length;
  metrics.foundInCatalogue = credited.filter((done, i) => done && inCatalogue[i]).length;
  metrics.missed = annotated.filter((_, i) => !credited[i]).map((book) => book.title);
  metrics.missedInCatalogue = annotated
    .filter((_, i) => !credited[i] && inCatalogue[i])
    .map((book) => book.title);
  return metrics;
}

function rank(item: PredictedBook): number {
  return item.status === 'matched' ? 0 : item.status === 'ambiguous' ? 1 : 2;
}

type Counts = Omit<PhotoMetrics, 'missed' | 'missedInCatalogue' | 'wrong' | 'wrongPersonal'>;

export interface Totals extends Counts {
  photos: number;
  /** found / annotated. */
  recall: number;
  /** foundInCatalogue / annotatedInCatalogue: the recall the scan itself is responsible for. */
  recallInCatalogue: number;
  /** matchedCorrect / matched (1 when nothing was matched). */
  precision: number;
  /** matchedCorrect / annotated: catalogue books added with no choice to make. */
  autoMatched: number;
  /**
   * (matchedCorrect + personalCorrect) / annotated: books added with no choice to make, the
   * personal books read clearly outside the catalogue included.
   */
  settled: number;
  /** personalCorrect / personal (1 when none). */
  personalPrecision: number;
}

export function totals(photos: readonly PhotoMetrics[]): Totals {
  const sum = (key: keyof Counts) => photos.reduce((total, photo) => total + photo[key], 0);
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
    personal: sum('personal'),
    personalCorrect: sum('personalCorrect'),
    found: sum('found'),
    annotatedInCatalogue: sum('annotatedInCatalogue'),
    foundInCatalogue: sum('foundInCatalogue'),
  };
  const ratio = (a: number, b: number, empty: number) => (b === 0 ? empty : a / b);
  return {
    ...result,
    recall: ratio(result.found, result.annotated, 0),
    recallInCatalogue: ratio(result.foundInCatalogue, result.annotatedInCatalogue, 0),
    precision: ratio(result.matchedCorrect, result.matched, 1),
    autoMatched: ratio(result.matchedCorrect, result.annotated, 0),
    settled: ratio(result.matchedCorrect + result.personalCorrect, result.annotated, 0),
    personalPrecision: ratio(result.personalCorrect, result.personal, 1),
  };
}

/** Targets of the brief (section 13). Not reached yet means: calibrate the thresholds. */
export const TARGET_RECALL = 0.85;
export const TARGET_PRECISION = 0.95;
