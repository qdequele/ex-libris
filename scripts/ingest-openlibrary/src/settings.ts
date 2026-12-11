import { BOOKS_INDEX } from '@exlibris/shared';
import type { KeyCreation, Settings } from 'meilisearch';

export const POPULARITY_RULE = 'popularity:desc';

/** Settings of the catalogue index (`BOOKS_INDEX`). `rankingRules` is derived from the instance's defaults. */
export const BOOKS_SETTINGS = {
  searchableAttributes: ['title', 'subtitle', 'authors', 'isbns'],
  filterableAttributes: ['isbns', 'languages', 'first_publish_year'],
  sortableAttributes: ['first_publish_year', 'popularity'],
  // Typos stay on for titles read by a vision model; an ISBN must match exactly.
  typoTolerance: { enabled: true, disableOnAttributes: ['isbns'] },
  // Word-level proximity is the slowest part of indexing tens of millions of documents.
  proximityPrecision: 'byAttribute',
} as const satisfies Settings;

/**
 * The app's search-only key. A key's value is derived from the master key and its uid,
 * so a fixed uid gives the app the same key on every run against the same instance.
 */
export const SEARCH_KEY = {
  uid: 'bcde9406-e2cd-46a2-8689-e99c0a37739a',
  name: 'exlibris-app-books-search',
  description: 'Search-only key for the books catalogue, embedded in the mobile app',
  actions: ['search'],
  indexes: [BOOKS_INDEX],
  expiresAt: null,
} as const satisfies KeyCreation;

/** The index's current ranking rules (its defaults on a new index) with popularity last. */
export function withPopularityRule(current: readonly string[]): string[] {
  return [...current.filter((rule) => !rule.startsWith('popularity:')), POPULARITY_RULE];
}

function sameList(a: readonly unknown[], b: readonly unknown[], ordered: boolean): boolean {
  if (a.length !== b.length) return false;
  const [x, y] = ordered ? [a, b] : [[...a].map(String).sort(), [...b].map(String).sort()];
  return x.every((value, i) => value === y[i]);
}

/** The subset of `desired` that differs from `current`, so a re-run enqueues nothing. */
export function settingsDiff(current: Settings, desired: Settings): Settings {
  const diff: Settings = {};
  const lists = [
    ['searchableAttributes', true],
    ['rankingRules', true],
    ['filterableAttributes', false],
    ['sortableAttributes', false],
  ] as const;
  for (const [key, ordered] of lists) {
    const want = desired[key];
    if (want && !sameList(current[key] ?? [], want, ordered)) Object.assign(diff, { [key]: want });
  }
  const wantTypos = desired.typoTolerance;
  const haveTypos = current.typoTolerance;
  if (
    wantTypos &&
    (haveTypos?.enabled !== wantTypos.enabled ||
      !sameList(haveTypos?.disableOnAttributes ?? [], wantTypos.disableOnAttributes ?? [], false))
  ) {
    diff.typoTolerance = wantTypos;
  }
  if (desired.proximityPrecision && current.proximityPrecision !== desired.proximityPrecision) {
    diff.proximityPrecision = desired.proximityPrecision;
  }
  return diff;
}
