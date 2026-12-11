import { describe, expect, it } from 'vitest';

import {
  formatInviteCode,
  inviteLink,
  normalizeInviteCode,
  parseInviteInput,
  parseInviteLink,
} from './invite-code';
import {
  canLendCopy,
  daysLate,
  isOverdue,
  loanActions,
  segmentLoans,
  todayIso,
  type LoanRole,
  type LoanStatus,
  type LoanType,
} from './loan-state';
import { routeForNotification } from './notification-routes';
import { formatMemberStat, rankMembers, readPercent } from './reading-stats';

describe('invite codes', () => {
  it('normalises spaces, case and dashes', () => {
    expect(normalizeInviteCode(' k7qm-2xpa ')).toBe('K7QM2XPA');
    expect(normalizeInviteCode('K7QM 2XPA')).toBe('K7QM2XPA');
    expect(normalizeInviteCode('k7qm–2xpa')).toBe('K7QM2XPA');
    expect(normalizeInviteCode('k7.qm_2x pa')).toBe('K7QM2XPA');
  });

  it('formats a code in groups of four', () => {
    expect(formatInviteCode('k7qm2xpa')).toBe('K7QM 2XPA');
    expect(formatInviteCode('ABCDEF')).toBe('ABCD EF');
  });

  it('reads the token of both link forms', () => {
    expect(parseInviteLink('exlibris://invite/abc123')).toBe('abc123');
    expect(parseInviteLink('exlibris:///invite/abc123')).toBe('abc123');
    expect(parseInviteLink('exp://192.168.1.12:8090/--/invite/abc123')).toBe('abc123');
    expect(parseInviteLink('exp://127.0.0.1:8090/--/invite/abc123?foo=1#x')).toBe('abc123');
    expect(parseInviteLink('/invite/abc123')).toBe('abc123');
    expect(parseInviteLink('https://exlibris.app/invite/abc123/')).toBe('abc123');
    expect(inviteLink('abc123')).toBe('exlibris://invite/abc123');
    expect(parseInviteLink(inviteLink('abc123'))).toBe('abc123');
  });

  it('rejects other links', () => {
    expect(parseInviteLink('exlibris://library/abc')).toBeNull();
    expect(parseInviteLink('exlibris://invite/')).toBeNull();
    expect(parseInviteLink('exlibris://invite/abc/def')).toBeNull();
    expect(parseInviteLink('K7QM 2XPA')).toBeNull();
    expect(parseInviteLink('')).toBeNull();
  });

  it('tells a pasted link from a typed code', () => {
    expect(parseInviteInput('exlibris://invite/abc123')).toEqual({
      kind: 'token',
      value: 'abc123',
    });
    expect(parseInviteInput('  Rejoins-moi : ')).toBeNull();
    expect(parseInviteInput('k7qm-2xpa')).toEqual({ kind: 'code', value: 'K7QM2XPA' });
    expect(parseInviteInput('ab')).toBeNull();
  });
});

describe('loan state', () => {
  const statuses: LoanStatus[] = ['pending', 'active', 'returned', 'completed', 'cancelled'];

  it('offers cancel to the lender and an answer to the recipient while pending', () => {
    for (const type of ['loan', 'gift'] as LoanType[]) {
      expect(loanActions({ type, status: 'pending' }, 'lender')).toEqual({
        markReturned: false,
        cancel: true,
        respond: false,
      });
      expect(loanActions({ type, status: 'pending' }, 'borrower')).toEqual({
        markReturned: false,
        cancel: false,
        respond: true,
      });
    }
  });

  it('offers "marquer comme rendu" to the lender of an active loan only', () => {
    expect(loanActions({ type: 'loan', status: 'active' }, 'lender').markReturned).toBe(true);
    expect(loanActions({ type: 'loan', status: 'active' }, 'borrower')).toEqual({
      markReturned: false,
      cancel: false,
      respond: false,
    });
    expect(loanActions({ type: 'gift', status: 'active' }, 'lender').markReturned).toBe(false);
  });

  it('offers nothing once finished', () => {
    for (const status of ['returned', 'completed', 'cancelled'] as LoanStatus[]) {
      for (const role of ['lender', 'borrower'] as LoanRole[]) {
        expect(Object.values(loanActions({ type: 'loan', status }, role))).toEqual([
          false,
          false,
          false,
        ]);
      }
    }
  });

  it('hides lend and give while a loan is open', () => {
    expect(canLendCopy({ status: 'home' }, [])).toBe(true);
    expect(canLendCopy({ status: 'home' }, [{ status: 'returned' }])).toBe(true);
    expect(canLendCopy({ status: 'home' }, [{ status: 'pending' }])).toBe(false);
    expect(canLendCopy({ status: 'lent_out' }, [])).toBe(false);
    expect(statuses.filter((status) => !canLendCopy({ status: 'home' }, [{ status }]))).toEqual([
      'pending',
      'active',
    ]);
  });

  it('computes overdue from the due date', () => {
    const loan = { type: 'loan' as const, status: 'active' as const, due_date: '2026-12-10' };
    expect(isOverdue(loan, '2026-12-11')).toBe(true);
    expect(daysLate(loan, '2026-12-14')).toBe(4);
    expect(isOverdue(loan, '2026-12-10')).toBe(false);
    expect(isOverdue({ ...loan, due_date: null }, '2027-01-01')).toBe(false);
    expect(isOverdue({ ...loan, status: 'returned' }, '2027-01-01')).toBe(false);
    expect(isOverdue({ ...loan, status: 'pending' }, '2027-01-01')).toBe(false);
    expect(isOverdue({ ...loan, type: 'gift' }, '2027-01-01')).toBe(false);
    expect(daysLate(loan, '2026-12-09')).toBeNull();
    expect(todayIso(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });

  it('sorts loans into the Prêts segments', () => {
    const make = (
      id: string,
      role: LoanRole,
      status: LoanStatus,
      due_date: string | null = null,
      created_at = '2026-12-01T10:00:00Z',
    ) => ({ id, role, status, type: 'loan' as const, due_date, created_at });
    const result = segmentLoans(
      [
        make('a', 'lender', 'active', '2026-12-20'),
        make('b', 'lender', 'active', '2026-12-01'),
        make('c', 'lender', 'pending'),
        make('d', 'borrower', 'active'),
        make('e', 'borrower', 'pending'),
        make('f', 'lender', 'returned', null, '2026-11-01T10:00:00Z'),
        make('g', 'borrower', 'cancelled', null, '2026-11-20T10:00:00Z'),
      ],
      '2026-12-11',
    );
    const ids = (list: { id: string }[]) => list.map((loan) => loan.id);
    expect(ids(result.lent)).toEqual(['b', 'a', 'c']);
    expect(ids(result.overdue)).toEqual(['b']);
    expect(ids(result.borrowed)).toEqual(['d']);
    expect(ids(result.toAnswer)).toEqual(['e']);
    expect(ids(result.history)).toEqual(['g', 'f']);
  });
});

describe('reading stats', () => {
  const member = (name: string, read_count: number) => ({
    member_id: name,
    display_name: name,
    is_managed: false,
    read_count,
  });

  it('computes rounded-down percentages', () => {
    expect(readPercent(128, 305)).toBe(41);
    expect(readPercent(304, 305)).toBe(99);
    expect(readPercent(305, 305)).toBe(100);
    expect(readPercent(3, 0)).toBe(0);
  });

  it('ranks by share, then name', () => {
    const ranked = rankMembers(
      [member('Quentin', 95), member('Claire', 128), member('Alice', 95), member('Léo', 0)],
      305,
    );
    expect(ranked.map((m) => m.display_name)).toEqual(['Claire', 'Alice', 'Quentin', 'Léo']);
    expect(ranked[0]?.percent).toBe(41);
  });

  it('formats a row', () => {
    expect(formatMemberStat({ percent: 42, read_count: 128 }, 305)).toBe(
      '42 % — 128 sur 305 œuvres',
    );
    expect(formatMemberStat({ percent: 0, read_count: 0 }, 1)).toBe('0 % — 0 sur 1 œuvre');
  });
});

describe('notification routes', () => {
  it('leads to the right screen', () => {
    expect(routeForNotification({ type: 'loan_returned', data: { copy_id: 'c1' } })).toEqual({
      pathname: '/library/[copyId]',
      params: { copyId: 'c1' },
    });
    expect(routeForNotification({ type: 'loan_accepted', data: {} })).toEqual({
      pathname: '/loans',
      params: { segment: 'lent' },
    });
    expect(routeForNotification({ type: 'gift_proposed', data: { loan_id: 'l' } })).toEqual({
      pathname: '/loans',
    });
    expect(routeForNotification({ type: 'loan_overdue', data: {} })).toEqual({
      pathname: '/loans',
      params: { segment: 'overdue' },
    });
    expect(routeForNotification({ type: 'member_joined', data: { household_id: 'h' } })).toEqual({
      pathname: '/settings/library',
      params: { householdId: 'h' },
    });
    expect(routeForNotification({ type: 'friend_added', data: {} })).toBeNull();
    expect(routeForNotification({ type: 'something_new', data: {} })).toBeNull();
  });
});
