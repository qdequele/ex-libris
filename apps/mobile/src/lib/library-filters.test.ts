import { describe, expect, it } from 'vitest';

import {
  buildLibraryFilter,
  containsPattern,
  DEFAULT_FILTERS,
  escapeLikePattern,
  hasActiveFilters,
  matchesFilters,
  quoteFilterValue,
} from './library-filters';

const doc = {
  read_by: ['m1'],
  reading_by: ['m2'],
  to_read_by: [],
  location: 'Salon',
  status: 'home' as const,
};

describe('quoteFilterValue', () => {
  it('escapes quotes and backslashes', () => {
    expect(quoteFilterValue('Étagère "haute" \\ 2')).toBe('"Étagère \\"haute\\" \\\\ 2"');
  });
});

describe('buildLibraryFilter', () => {
  it('always restricts to the household', () => {
    expect(buildLibraryFilter('h1', 'm1', DEFAULT_FILTERS)).toEqual(['household_id = "h1"']);
  });

  it('maps each read filter to the active profile', () => {
    const clause = (read: typeof DEFAULT_FILTERS.read) =>
      buildLibraryFilter('h1', 'm1', { ...DEFAULT_FILTERS, read })[1];
    expect(clause('read')).toBe('read_by = "m1"');
    expect(clause('reading')).toBe('reading_by = "m1"');
    expect(clause('to_read')).toBe('to_read_by = "m1"');
    expect(clause('unread')).toBe('NOT read_by = "m1"');
  });

  it('adds location and status', () => {
    expect(
      buildLibraryFilter('h1', 'm1', {
        ...DEFAULT_FILTERS,
        location: 'Salon',
        status: 'lent_out',
      }),
    ).toEqual(['household_id = "h1"', 'location = "Salon"', 'status = "lent_out"']);
  });

  it('lists the copies lent to the library, without status, location or reading filter', () => {
    expect(
      buildLibraryFilter('h1', 'm1', {
        ...DEFAULT_FILTERS,
        scope: 'borrowed',
        read: 'read',
        location: 'Salon',
        status: 'home',
      }),
    ).toEqual(['doc_kind = "borrower"', 'borrower_household_id = "h1"']);
  });
});

describe('matchesFilters', () => {
  it('follows the same semantics as the Meilisearch filter', () => {
    expect(matchesFilters(doc, 'm1', { ...DEFAULT_FILTERS, read: 'read' })).toBe(true);
    expect(matchesFilters(doc, 'm1', { ...DEFAULT_FILTERS, read: 'unread' })).toBe(false);
    expect(matchesFilters(doc, 'm2', { ...DEFAULT_FILTERS, read: 'unread' })).toBe(true);
    expect(matchesFilters(doc, 'm2', { ...DEFAULT_FILTERS, read: 'reading' })).toBe(true);
    expect(matchesFilters(doc, 'm3', { ...DEFAULT_FILTERS, read: 'to_read' })).toBe(false);
    expect(matchesFilters(doc, 'm1', { ...DEFAULT_FILTERS, location: 'Bureau' })).toBe(false);
    expect(matchesFilters(doc, 'm1', { ...DEFAULT_FILTERS, status: 'home' })).toBe(true);
  });
});

describe('hasActiveFilters', () => {
  it('is false only for the defaults', () => {
    expect(hasActiveFilters(DEFAULT_FILTERS)).toBe(false);
    expect(hasActiveFilters({ ...DEFAULT_FILTERS, location: 'Salon' })).toBe(true);
  });
});

describe('ilike patterns', () => {
  it('escapes wildcards so input is matched literally', () => {
    expect(escapeLikePattern('100%_\\')).toBe('100\\%\\_\\\\');
    expect(containsPattern('  petit prince ')).toBe('%petit prince%');
  });
});
