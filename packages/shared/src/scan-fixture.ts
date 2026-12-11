import type { Bbox } from './scan-geometry.ts';
import type { MatchStatus } from './scan.ts';

/**
 * Canned vision results of the `fixture` provider (`VISION_PROVIDER=fixture`): the whole scan
 * flow runs locally and in tests without any API key. Books exist in the catalogue (the 500,000
 * most edited Open Library works), with the usual troubles of real spines: a typo, a missing
 * author, an unreadable spine, a generic title, a book that is in no catalogue.
 *
 * `expected` is what the matching should give on the local catalogue; the integration tests
 * check it.
 */
export interface FixtureBook {
  title: string | null;
  author: string | null;
  confidence: number;
  /** Fractions of the full photo. */
  bbox: Bbox;
  notes: string | null;
  expected: { status: MatchStatus; workId?: string };
}

/** Two shelves of seven spines each, left to right. */
function spine(row: 0 | 1, slot: number): Bbox {
  const y = row === 0 ? 0.05 : 0.55;
  return [0.04 + slot * 0.135, y, 0.06, 0.38];
}

export const FIXTURE_SHELF: readonly FixtureBook[] = [
  {
    title: 'Le Petit Prince',
    author: 'Antoine de Saint-Exupéry',
    confidence: 0.97,
    bbox: spine(0, 0),
    notes: null,
    expected: { status: 'matched', workId: 'OL10263W' },
  },
  {
    title: "L'Étranger",
    author: 'Albert Camus',
    confidence: 0.95,
    bbox: spine(0, 1),
    notes: null,
    expected: { status: 'matched', workId: 'OL1230613W' },
  },
  {
    title: 'Germinal',
    author: 'Émile Zola',
    confidence: 0.93,
    // Across the vertical overlap of two tile columns: seen twice, merged once.
    bbox: spine(0, 2),
    notes: null,
    expected: { status: 'matched', workId: 'OL118986W' },
  },
  {
    // Reading error: "Nior".
    title: 'Le Rouge et le Nior',
    author: 'Stendhal',
    confidence: 0.71,
    bbox: spine(0, 3),
    notes: 'vertical text, slightly blurred',
    expected: { status: 'matched', workId: 'OL733640W' },
  },
  {
    // No author on the spine.
    title: 'Voyage au bout de la nuit',
    author: null,
    confidence: 0.9,
    bbox: spine(0, 4),
    notes: null,
    expected: { status: 'matched', workId: 'OL1287903W' },
  },
  {
    title: '1984',
    author: 'George Orwell',
    confidence: 0.96,
    bbox: spine(0, 5),
    notes: null,
    expected: { status: 'matched', workId: 'OL1168083W' },
  },
  {
    title: null,
    author: null,
    confidence: 0.2,
    bbox: spine(0, 6),
    notes: 'thin spine, text not readable',
    expected: { status: 'not_found' },
  },
  {
    title: 'Bel-Ami',
    author: 'Guy de Maupassant',
    confidence: 0.94,
    bbox: spine(1, 0),
    notes: null,
    expected: { status: 'matched', workId: 'OL93842W' },
  },
  {
    title: 'Du côté de chez Swann',
    author: 'Marcel Proust',
    confidence: 0.92,
    bbox: spine(1, 1),
    notes: null,
    expected: { status: 'matched', workId: 'OL30053009W' },
  },
  {
    title: 'The Hobbit',
    author: 'J.R.R. Tolkien',
    confidence: 0.95,
    bbox: spine(1, 2),
    notes: null,
    expected: { status: 'matched', workId: 'OL27482W' },
  },
  {
    // Generic title, no author: several poets wrote "Poèmes".
    title: 'Poèmes',
    author: null,
    confidence: 0.8,
    bbox: spine(1, 3),
    notes: null,
    expected: { status: 'ambiguous' },
  },
  {
    title: 'Candide',
    author: 'Voltaire',
    confidence: 0.93,
    bbox: spine(1, 4),
    notes: null,
    expected: { status: 'matched', workId: 'OL100672W' },
  },
  {
    // A family-printed book: in no catalogue.
    title: 'Les Carnets de la rue Pastourelle',
    author: 'Hélène Vasseur-Marchand',
    confidence: 0.88,
    bbox: spine(1, 5),
    notes: null,
    expected: { status: 'not_found' },
  },
  {
    title: 'Notre-Dame de Paris',
    author: 'Victor Hugo',
    confidence: 0.9,
    bbox: spine(1, 6),
    notes: null,
    expected: { status: 'matched', workId: 'OL15202030W' },
  },
];

/** Photo search fixture: one cover held in hand and one spine next to it. */
export const FIXTURE_PHOTO_SEARCH: readonly FixtureBook[] = [
  {
    title: 'Le Petit Prince',
    author: 'Antoine de Saint-Exupéry',
    confidence: 0.98,
    bbox: [0.1, 0.1, 0.55, 0.8],
    notes: 'cover',
    expected: { status: 'matched', workId: 'OL10263W' },
  },
  {
    title: "L'Écume des jours",
    author: 'Boris Vian',
    confidence: 0.9,
    bbox: [0.75, 0.05, 0.1, 0.9],
    notes: null,
    expected: { status: 'matched', workId: 'OL708597W' },
  },
];
