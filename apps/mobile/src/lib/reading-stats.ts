/**
 * Reading statistics of a library: for each person (account or managed profile), how many of
 * the library's works they have read. Pure.
 */

export type MemberReadCount = {
  member_id: string;
  display_name: string;
  is_managed: boolean;
  /** Works of the library this person has read. */
  read_count: number;
};

export type MemberStat = MemberReadCount & {
  /** 0..100, rounded down so 99.6 % never shows as 100 % before the last book. */
  percent: number;
  /** 0..1, for the bar. */
  share: number;
};

export function readShare(read: number, total: number): number {
  if (total <= 0 || read <= 0) return 0;
  return Math.min(1, read / total);
}

export function readPercent(read: number, total: number): number {
  return Math.floor(readShare(read, total) * 100);
}

/** One row per person, highest share first, then by name (French collation). */
export function rankMembers(members: readonly MemberReadCount[], totalWorks: number): MemberStat[] {
  return members
    .map((member) => ({
      ...member,
      share: readShare(member.read_count, totalWorks),
      percent: readPercent(member.read_count, totalWorks),
    }))
    .sort(
      (a, b) =>
        b.share - a.share ||
        b.read_count - a.read_count ||
        a.display_name.localeCompare(b.display_name, 'fr-FR'),
    );
}

const numberFormat = new Intl.NumberFormat('fr-FR');

/** "42 % — 128 sur 305 œuvres" (a non-breaking space before %, as in French typography). */
export function formatMemberStat(
  stat: Pick<MemberStat, 'percent' | 'read_count'>,
  totalWorks: number,
) {
  const works = totalWorks <= 1 ? 'œuvre' : 'œuvres';
  return `${stat.percent} % — ${numberFormat.format(stat.read_count)} sur ${numberFormat.format(totalWorks)} ${works}`;
}
