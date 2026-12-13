import { QueryClient } from '@tanstack/react-query';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30 * 1000,
      retry: 1,
    },
  },
});

/** Query keys, in one place so invalidations stay consistent. */
export const queryKeys = {
  context: ['me', 'context'] as const,
  /** Everything derived from the library of a household (list, locations, owned works). */
  library: (householdId: string) => ['library', householdId] as const,
  libraryList: (householdId: string) => ['library', householdId, 'list'] as const,
  locations: (householdId: string) => ['library', householdId, 'locations'] as const,
  owned: (householdId: string) => ['library', householdId, 'owned'] as const,
  copy: (copyId: string) => ['copy', copyId] as const,
  catalogueSuggestion: (copyId: string) => ['catalogue-suggestion', copyId] as const,
  books: (query: string) => ['books', 'search', query] as const,
  /** Shelf scans of a household (open sessions for "Reprendre le scan en cours"). */
  openScans: (householdId: string) => ['scans', householdId, 'open'] as const,
  scanSession: (sessionId: string) => ['scan', sessionId] as const,
  scanUrls: (paths: readonly string[]) => ['scan-urls', ...paths] as const,
  // Phase 3
  /** Copies per library, for the library switcher. */
  libraryCounts: (householdIds: readonly string[]) => ['library-counts', ...householdIds] as const,
  readingStats: (householdId: string) => ['library', householdId, 'reading-stats'] as const,
  libraryTotals: (householdId: string) => ['library', householdId, 'totals'] as const,
  myInvites: ['me', 'invites'] as const,
  invitePreview: (tokenOrCode: string) => ['invite', tokenOrCode] as const,
  myLoans: ['me', 'loans'] as const,
  friends: ['me', 'friends'] as const,
  provenance: (copyId: string) => ['copy', copyId, 'provenance'] as const,
  borrowedCopy: (copyId: string) => ['copy', copyId, 'borrowed'] as const,
  notifications: ['me', 'notifications'] as const,
  coverUrl: (path: string) => ['cover-url', path] as const,
  /** Every read of one profile (statuses of books lent to me, not in my library's index). */
  memberReads: (memberId: string) => ['library', 'member-reads', memberId] as const,
  // Phase 4: everything under `social` is refetched after a remote change.
  social: ['social'] as const,
  friendRequests: ['social', 'requests'] as const,
  people: (query: string) => ['social', 'people', query] as const,
  friendProfile: (userId: string) => ['social', 'friend', userId] as const,
  friendLibraries: (userId: string) => ['social', 'friend', userId, 'libraries'] as const,
  friendCopies: (householdId: string, query: string | null) =>
    ['social', 'friend-library', householdId, query ?? ''] as const,
  workReviews: (workKey: string) => ['social', 'reviews', workKey] as const,
  friendsWithWork: (workKey: string) => ['social', 'who-has', workKey] as const,
  // Reading lists (issue #9), under `library` so a library write refreshes them too.
  readingLists: (householdId: string) => ['library', householdId, 'reading-lists'] as const,
  readingList: (listId: string) => ['reading-list', listId] as const,
};
