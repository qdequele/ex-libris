import {
  formatInviteCode,
  inviteLink,
  normalizeInviteCode,
  type LoanStatus,
  type LoanType,
} from '@exlibris/shared';
import { describe, expect, it } from 'vitest';

import { parseInviteInput, parseInviteLink } from './invite-code';
import {
  canLendCopy,
  daysLate,
  isOverdue,
  loanActions,
  roleOf,
  segmentLoans,
  todayIso,
  type LoanRole,
} from './loan-state';
import { routeForNotification } from './notification-routes';
import { notificationLine } from './notification-text';
import { isUnusedDefaultLibrary } from './onboarding';
import { provenanceLines } from './provenance';
import { formatMemberStat, rankMembers, readPercent } from './reading-stats';

describe('invite links and codes', () => {
  const token = 'a'.repeat(48);

  it('reads the token of both link forms', () => {
    expect(parseInviteLink(`exlibris://invite/${token}`)).toBe(token);
    expect(parseInviteLink(`exlibris:///invite/${token}`)).toBe(token);
    expect(parseInviteLink(`exp://192.168.1.12:8090/--/invite/${token}`)).toBe(token);
    expect(parseInviteLink(`exp://127.0.0.1:8090/--/invite/${token}?foo=1#x`)).toBe(token);
    expect(parseInviteLink(`/invite/${token}`)).toBe(token);
    expect(parseInviteLink(`https://exlibris.app/invite/${token}/`)).toBe(token);
    expect(parseInviteLink(inviteLink(token))).toBe(token);
  });

  it('rejects other links', () => {
    expect(parseInviteLink('exlibris://library/abc')).toBeNull();
    expect(parseInviteLink('exlibris://invite/')).toBeNull();
    expect(parseInviteLink('exlibris://invite/abc/def')).toBeNull();
    expect(parseInviteLink('ABCDE-FGHJK')).toBeNull();
    expect(parseInviteLink('')).toBeNull();
  });

  it('normalises a typed code: spaces, case and dashes', () => {
    expect(parseInviteInput(' abcde-fghjk ')).toBe('ABCDEFGHJK');
    expect(parseInviteInput('ABCDE FGHJK')).toBe('ABCDEFGHJK');
    expect(parseInviteInput('abcde–fghjk')).toBe('ABCDEFGHJK');
    expect(normalizeInviteCode('ab cd-ef')).toBe('ABCDEF');
    expect(formatInviteCode('abcdefghjk')).toBe('ABCDE-FGHJK');
  });

  it('tells a pasted link from a typed code', () => {
    expect(parseInviteInput(`exp://127.0.0.1:8090/--/invite/${token}`)).toBe(token);
    expect(parseInviteInput(`exlibris://invite/${token}`)).toBe(token);
    expect(parseInviteInput('Rejoins-moi')).toBeNull();
    expect(parseInviteInput('ABCDE')).toBeNull();
    // I, L, O, 0 and 1 are not in the code alphabet.
    expect(parseInviteInput('ABCDE-FGHJ1')).toBeNull();
  });
});

describe('loan state', () => {
  const statuses: LoanStatus[] = [
    'pending',
    'active',
    'returned',
    'completed',
    'cancelled',
    'declined',
  ];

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

  it('offers "marquer comme rendu" on an active loan, to both sides', () => {
    expect(loanActions({ type: 'loan', status: 'active' }, 'lender').markReturned).toBe(true);
    expect(loanActions({ type: 'loan', status: 'active' }, 'borrower')).toEqual({
      markReturned: true,
      cancel: false,
      respond: false,
    });
    expect(loanActions({ type: 'gift', status: 'active' }, 'lender').markReturned).toBe(false);
  });

  it('offers nothing once finished', () => {
    for (const status of ['returned', 'completed', 'cancelled', 'declined'] as LoanStatus[]) {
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
      direction: 'lent' | 'borrowed',
      status: LoanStatus,
      due_date: string | null = null,
      created_at = '2026-12-01T10:00:00Z',
    ) => ({ id, direction, status, type: 'loan' as const, due_date, created_at });
    const result = segmentLoans(
      [
        make('a', 'lent', 'active', '2026-12-20'),
        make('b', 'lent', 'active', '2026-12-01'),
        make('c', 'lent', 'pending'),
        make('d', 'borrowed', 'active', '2026-12-05'),
        make('e', 'borrowed', 'pending'),
        make('f', 'lent', 'returned', null, '2026-11-01T10:00:00Z'),
        make('g', 'borrowed', 'declined', null, '2026-11-20T10:00:00Z'),
      ],
      '2026-12-11',
    );
    const ids = (list: { id: string }[]) => list.map((loan) => loan.id);
    expect(ids(result.lent)).toEqual(['b', 'a', 'c']);
    expect(ids(result.overdue)).toEqual(['b', 'd']);
    expect(ids(result.borrowed)).toEqual(['d']);
    expect(ids(result.toAnswer)).toEqual(['e']);
    expect(ids(result.history)).toEqual(['g', 'f']);
    expect(roleOf({ direction: 'borrowed' })).toBe('borrower');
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
    expect(routeForNotification({ type: 'loan_returned', payload: { loan_id: 'l' } })).toEqual({
      pathname: '/loans',
      params: { segment: 'lent' },
    });
    expect(routeForNotification({ type: 'loan_received', payload: {} })).toEqual({
      pathname: '/loans',
    });
    expect(routeForNotification({ type: 'return_reminder', payload: { kind: 'overdue' } })).toEqual(
      { pathname: '/loans', params: { segment: 'overdue' } },
    );
    expect(
      routeForNotification({ type: 'return_reminder', payload: { kind: 'due_tomorrow' } }),
    ).toEqual({ pathname: '/loans', params: { segment: 'borrowed' } });
    expect(
      routeForNotification({ type: 'household_joined', payload: { household_id: 'h' } }),
    ).toEqual({ pathname: '/settings/library', params: { householdId: 'h' } });
    expect(
      routeForNotification({ type: 'invite_accepted', payload: { invite_type: 'friend' } }),
    ).toBeNull();
  });
});

describe('provenance', () => {
  const labels = {
    added: (d: string) => `Ajouté le ${d}`,
    addedTo: (l: string, d: string) => `Ajouté à « ${l} » le ${d}`,
    lent: (n: string, d: string) => `Prêté à ${n} le ${d}`,
    returned: (d: string) => `Rendu le ${d}`,
    given: (n: string, d: string) => `Offert à ${n} le ${d}`,
    received: (n: string, d: string) => `Offert par ${n} le ${d}`,
    unknownName: 'quelqu’un',
  };
  const party = (household_name: string | null, person_name: string | null) => ({
    household_name,
    person_name,
  });
  const event = (
    id: string,
    type: 'added' | 'lent' | 'returned' | 'given' | 'received',
    from: ReturnType<typeof party>,
    to: ReturnType<typeof party>,
    loan_id: string | null = null,
  ) => ({
    id,
    type,
    at: `2026-0${id}-01`,
    loan_id,
    loan_type: null,
    from,
    to,
  });

  it('writes one line per step, and one for a gift to someone with the app', () => {
    const lines = provenanceLines(
      [
        event('1', 'added', party(null, null), party('Maison', 'Quentin')),
        event('2', 'lent', party('Maison', 'Quentin'), party(null, 'Paul'), 'l1'),
        event('3', 'returned', party(null, 'Paul'), party('Maison', null), 'l1'),
        event('4', 'given', party('Maison', 'Quentin'), party('Chez Claire', 'Claire'), 'l2'),
        event('5', 'received', party('Maison', 'Quentin'), party('Chez Claire', 'Claire'), 'l2'),
        event('6', 'given', party('Chez Claire', 'Claire'), party(null, null), 'l3'),
      ],
      labels,
      (value) => value,
    );
    expect(lines.map((line) => line.text)).toEqual([
      'Ajouté à « Maison » le 2026-01-01',
      'Prêté à Paul le 2026-02-01',
      'Rendu le 2026-03-01',
      'Offert par Quentin le 2026-05-01',
      'Offert à quelqu’un le 2026-06-01',
    ]);
  });
});

describe('notification text', () => {
  const line = notificationLine;

  it('invite_accepted', () => {
    expect(line('invite_accepted', { invite_type: 'friend', by_name: 'Claire' })).toBe(
      'Claire a accepté ton invitation.',
    );
    expect(line('invite_accepted', { by_name: null })).toBe('Quelqu’un a accepté ton invitation.');
  });

  it('household_joined', () => {
    expect(line('household_joined', { member_name: 'Dan', household_name: 'Maison' })).toBe(
      'Dan a rejoint « Maison ».',
    );
    expect(line('household_joined', {})).toBe('Quelqu’un a rejoint ta bibliothèque.');
  });

  it('loan_received, loan and gift', () => {
    expect(
      line('loan_received', { loan_type: 'loan', from_name: 'Claire', book_title: 'Nadja' }),
    ).toBe('Claire te propose de te prêter « Nadja ».');
    expect(
      line('loan_received', { loan_type: 'gift', from_name: 'Claire', book_title: 'Nadja' }),
    ).toBe('Claire te propose de t’offrir « Nadja ».');
    expect(line('loan_received', {})).toBe('Quelqu’un te propose de te prêter un livre.');
  });

  it('loan_accepted, loan and gift', () => {
    expect(line('loan_accepted', { loan_type: 'loan', by_name: 'Dan', book_title: 'Nadja' })).toBe(
      'Dan a accepté le prêt de « Nadja ».',
    );
    expect(line('loan_accepted', { loan_type: 'gift', by_name: 'Dan', book_title: 'Nadja' })).toBe(
      'Dan a accepté « Nadja ».',
    );
  });

  it('loan_declined', () => {
    expect(line('loan_declined', { loan_type: 'loan', by_name: 'Dan', book_title: 'Nadja' })).toBe(
      'Dan a refusé « Nadja ».',
    );
    expect(line('loan_declined', {})).toBe('Quelqu’un a refusé un livre.');
  });

  it('loan_returned', () => {
    expect(line('loan_returned', { by_name: 'Dan', book_title: 'Nadja' })).toBe(
      '« Nadja » est rendu, d’après Dan.',
    );
    expect(line('loan_returned', {})).toBe('Un livre est rendu, d’après ton ami.');
  });

  it('return_reminder: due tomorrow, overdue, and to the lender', () => {
    const base = { book_title: 'Nadja', lender_name: 'Claire', to_lender: false };
    expect(line('return_reminder', { ...base, kind: 'due_tomorrow' })).toBe(
      '« Nadja » est à rendre demain à Claire.',
    );
    expect(line('return_reminder', { ...base, kind: 'overdue' })).toBe(
      '« Nadja » devait être rendu à Claire.',
    );
    expect(line('return_reminder', { kind: 'overdue', to_lender: true, book_title: 'Nadja' })).toBe(
      'Ton emprunteur devait te rendre « Nadja ».',
    );
    expect(line('return_reminder', { kind: 'due_tomorrow' })).toBe(
      'Un livre est à rendre demain à son propriétaire.',
    );
  });

  it('falls back on a type the app does not know', () => {
    expect(line('club_invited', { by_name: 'Claire' })).toBe('Du nouveau dans ta bibliothèque.');
  });
});

describe('unused default library (onboarding join)', () => {
  const me = { id: 'm-me' };
  const library = { role: 'owner', my_member_id: me.id, members: [me] };

  it('is unused when I own it alone and it holds nothing', () => {
    expect(isUnusedDefaultLibrary({ library, copies: 0, customBooks: 0 })).toBe(true);
  });

  it('is kept as soon as it holds a copy or a book saved hors catalogue', () => {
    expect(isUnusedDefaultLibrary({ library, copies: 1, customBooks: 0 })).toBe(false);
    expect(isUnusedDefaultLibrary({ library, copies: 0, customBooks: 1 })).toBe(false);
  });

  it('is kept with another member, account or managed profile', () => {
    const other = { ...library, members: [me, { id: 'm-other' }] };
    expect(isUnusedDefaultLibrary({ library: other, copies: 0, customBooks: 0 })).toBe(false);
  });

  it('is kept when I am not its owner', () => {
    const member = { ...library, role: 'member' };
    expect(isUnusedDefaultLibrary({ library: member, copies: 0, customBooks: 0 })).toBe(false);
  });
});
