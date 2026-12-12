import { describe, expect, it } from 'vitest';

import { libraryHome, PILE_SIZE } from './library-home';

function item(
  id: string,
  createdAt: number,
  extra: Partial<{
    status: 'home' | 'lent_out' | 'given_away';
    reading_by: string[];
    to_read_by: string[];
    household_id: string | null;
  }> = {},
) {
  return {
    copy_id: id,
    created_at: createdAt,
    status: 'home' as const,
    reading_by: [],
    to_read_by: [],
    household_id: 'h1',
    ...extra,
  };
}

describe('libraryHome', () => {
  it('counts the copies at home and lent, not the ones given away or borrowed', () => {
    const home = libraryHome(
      [
        item('a', 1),
        item('b', 2, { status: 'lent_out' }),
        item('c', 3, { status: 'given_away' }),
        item('d', 4, { household_id: null }),
      ],
      'm1',
    );
    expect(home.total).toBe(2);
    expect(home.lentOut).toBe(1);
  });

  it('puts the books in progress before those waiting, newest first', () => {
    const home = libraryHome(
      [
        item('old-wait', 1, { to_read_by: ['m1'] }),
        item('reading', 2, { reading_by: ['m1'] }),
        item('new-wait', 3, { to_read_by: ['m1'] }),
        item('other', 4, { to_read_by: ['m2'] }),
      ],
      'm1',
    );
    expect(home.pile.map((i) => i.copy_id)).toEqual(['reading', 'new-wait', 'old-wait']);
    expect(home.toRead).toBe(2);
  });

  it('keeps the latest copies for "Rangés récemment" and caps the pile', () => {
    const many = Array.from({ length: PILE_SIZE + 5 }, (_, i) =>
      item(`b${i}`, i, { to_read_by: ['m1'] }),
    );
    const home = libraryHome(many, 'm1');
    expect(home.pile).toHaveLength(PILE_SIZE);
    expect(home.recent.map((i) => i.copy_id)).toEqual(['b14', 'b13', 'b12', 'b11']);
  });
});
