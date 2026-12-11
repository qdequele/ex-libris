import type { LibraryDoc, ReadStatus } from '@exlibris/shared';

/**
 * Reading statuses are per profile (household member) and per work. Pure helpers used for
 * display, filters and optimistic updates.
 */

type StatusLists = Pick<LibraryDoc, 'read_by' | 'reading_by' | 'to_read_by'>;

export function readStatusOf(doc: StatusLists, memberId: string): ReadStatus | null {
  if (doc.read_by.includes(memberId)) return 'read';
  if (doc.reading_by.includes(memberId)) return 'reading';
  if (doc.to_read_by.includes(memberId)) return 'to_read';
  return null;
}

const LIST_OF: Record<ReadStatus, keyof StatusLists> = {
  read: 'read_by',
  reading: 'reading_by',
  to_read: 'to_read_by',
};

/** The document with `memberId` moved to the list of `status` (or out of every list). */
export function withReadStatus<T extends StatusLists>(
  doc: T,
  memberId: string,
  status: ReadStatus | null,
): T {
  const without = (list: string[]) => list.filter((id) => id !== memberId);
  const next: T = {
    ...doc,
    read_by: without(doc.read_by),
    reading_by: without(doc.reading_by),
    to_read_by: without(doc.to_read_by),
  };
  if (status !== null) {
    const key = LIST_OF[status];
    next[key] = [...next[key], memberId].sort();
  }
  return next;
}

/** A row of the `reads` table, as the app reads it. */
export type ReadRow = {
  member_id: string;
  work_key: string;
  status: ReadStatus;
  /** `YYYY-MM-DD`. */
  finished_at: string | null;
};

/** Today in the device's time zone, as `YYYY-MM-DD` (what Postgres `current_date` would give). */
export function localIsoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The reads after `set_read_status(member, work, status)`, mirroring the RPC: `finished_at` is
 * kept (or set to today) when the status is `read`, cleared otherwise; a null status deletes.
 */
export function applyReadStatus(
  reads: readonly ReadRow[],
  memberId: string,
  workKey: string,
  status: ReadStatus | null,
  today: string,
): ReadRow[] {
  const previous = reads.find((r) => r.member_id === memberId && r.work_key === workKey);
  const others = reads.filter((r) => !(r.member_id === memberId && r.work_key === workKey));
  if (status === null) return others;
  const finishedAt = status === 'read' ? (previous?.finished_at ?? today) : null;
  return [...others, { member_id: memberId, work_key: workKey, status, finished_at: finishedAt }];
}

/** `read_by` / `reading_by` / `to_read_by` of a work from its reads. */
export function statusListsFromReads(reads: readonly ReadRow[], workKey: string): StatusLists {
  const lists: StatusLists = { read_by: [], reading_by: [], to_read_by: [] };
  for (const read of reads) {
    if (read.work_key === workKey) lists[LIST_OF[read.status]].push(read.member_id);
  }
  lists.read_by.sort();
  lists.reading_by.sort();
  lists.to_read_by.sort();
  return lists;
}

/** The statuses of one profile by work, from its reads. */
export function statusByWork(reads: readonly ReadRow[], memberId: string): Map<string, ReadStatus> {
  const statuses = new Map<string, ReadStatus>();
  for (const read of reads)
    if (read.member_id === memberId) statuses.set(read.work_key, read.status);
  return statuses;
}
