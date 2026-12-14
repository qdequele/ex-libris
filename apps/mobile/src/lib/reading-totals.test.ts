import { describe, expect, it } from 'vitest';

import { readingTotals } from './reading-stats';

describe('readingTotals', () => {
  it('counts reads by status and the books finished in the year', () => {
    expect(
      readingTotals(
        [
          { status: 'read', finished_at: '2026-03-02' },
          { status: 'read', finished_at: '2025-12-31' },
          { status: 'read', finished_at: null },
          { status: 'reading', finished_at: null },
          { status: 'to_read', finished_at: null },
          { status: 'to_read', finished_at: null },
        ],
        2026,
      ),
    ).toEqual({ read: 3, thisYear: 1, reading: 1, toRead: 2 });
  });

  it('is all zeros without reads', () => {
    expect(readingTotals([], 2026)).toEqual({ read: 0, thisYear: 0, reading: 0, toRead: 0 });
  });
});
