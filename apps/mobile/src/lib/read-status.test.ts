import { describe, expect, it } from 'vitest';

import {
  applyReadStatus,
  localIsoDate,
  readStatusOf,
  statusByWork,
  statusListsFromReads,
  withReadStatus,
  type ReadRow,
} from './read-status';

const lists = { read_by: ['a'], reading_by: ['b'], to_read_by: ['c'] };

describe('readStatusOf', () => {
  it('finds the status of a profile', () => {
    expect(readStatusOf(lists, 'a')).toBe('read');
    expect(readStatusOf(lists, 'b')).toBe('reading');
    expect(readStatusOf(lists, 'c')).toBe('to_read');
    expect(readStatusOf(lists, 'z')).toBeNull();
  });
});

describe('withReadStatus', () => {
  it('moves a profile between lists', () => {
    expect(withReadStatus(lists, 'b', 'read')).toEqual({
      read_by: ['a', 'b'],
      reading_by: [],
      to_read_by: ['c'],
    });
  });

  it('removes a profile from every list for a null status', () => {
    expect(withReadStatus(lists, 'a', null).read_by).toEqual([]);
  });

  it('keeps other fields', () => {
    expect(withReadStatus({ ...lists, title: 'Dune' }, 'a', null).title).toBe('Dune');
  });
});

describe('applyReadStatus', () => {
  const reads: ReadRow[] = [
    { member_id: 'a', work_key: 'ol:OL1W', status: 'read', finished_at: '2025-01-02' },
    { member_id: 'b', work_key: 'ol:OL1W', status: 'reading', finished_at: null },
  ];

  it('sets finished_at to today when a book becomes read', () => {
    const next = applyReadStatus(reads, 'b', 'ol:OL1W', 'read', '2026-12-11');
    expect(next.find((r) => r.member_id === 'b')).toMatchObject({
      status: 'read',
      finished_at: '2026-12-11',
    });
  });

  it('keeps an existing finished_at', () => {
    const next = applyReadStatus(reads, 'a', 'ol:OL1W', 'read', '2026-12-11');
    expect(next.find((r) => r.member_id === 'a')?.finished_at).toBe('2025-01-02');
  });

  it('clears finished_at for another status and deletes for null', () => {
    expect(
      applyReadStatus(reads, 'a', 'ol:OL1W', 'to_read', '2026-12-11').find(
        (r) => r.member_id === 'a',
      )?.finished_at,
    ).toBeNull();
    expect(applyReadStatus(reads, 'a', 'ol:OL1W', null, '2026-12-11')).toHaveLength(1);
  });
});

describe('statusListsFromReads', () => {
  it('builds sorted lists for one work', () => {
    const reads: ReadRow[] = [
      { member_id: 'z', work_key: 'w', status: 'read', finished_at: null },
      { member_id: 'a', work_key: 'w', status: 'read', finished_at: null },
      { member_id: 'b', work_key: 'other', status: 'reading', finished_at: null },
    ];
    expect(statusListsFromReads(reads, 'w')).toEqual({
      read_by: ['a', 'z'],
      reading_by: [],
      to_read_by: [],
    });
  });
});

describe('localIsoDate', () => {
  it('formats a local date', () => {
    expect(localIsoDate(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });
});

describe('statusByWork', () => {
  it("keeps only the profile's reads, by work (a book lent to me)", () => {
    const reads: ReadRow[] = [
      { member_id: 'me', work_key: 'ol:W1', status: 'reading', finished_at: null },
      { member_id: 'me', work_key: 'custom:x', status: 'read', finished_at: '2026-12-01' },
      { member_id: 'other', work_key: 'ol:W2', status: 'read', finished_at: null },
    ];
    const statuses = statusByWork(reads, 'me');
    expect(statuses.get('ol:W1')).toBe('reading');
    expect(statuses.get('custom:x')).toBe('read');
    expect(statuses.has('ol:W2')).toBe(false);
  });
});
