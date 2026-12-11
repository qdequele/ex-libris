import type { CopyAvailability } from '@exlibris/shared';

/** Params of the friend-book sheet (a copy of a friend's library, read only). */
export function friendBookParams(
  copy: {
    copy_id: string;
    work_key: string;
    title: string;
    authors: string[];
    cover_url: string | null;
    availability: CopyAvailability;
  },
  library: { householdId: string; libraryName: string },
) {
  return {
    pathname: '/friend-book' as const,
    params: {
      copyId: copy.copy_id,
      workKey: copy.work_key,
      title: copy.title,
      authors: JSON.stringify(copy.authors),
      coverUrl: copy.cover_url ?? '',
      availability: copy.availability,
      householdId: library.householdId,
      libraryName: library.libraryName,
    },
  };
}

/** The authors param back to a list (garbage gives none). */
export function parseAuthors(value: string | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === 'string') : [];
  } catch {
    return [];
  }
}
