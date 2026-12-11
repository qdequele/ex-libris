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
  books: (query: string) => ['books', 'search', query] as const,
  /** Shelf scans of a household (open sessions for "Reprendre le scan en cours"). */
  openScans: (householdId: string) => ['scans', householdId, 'open'] as const,
  scanSession: (sessionId: string) => ['scan', sessionId] as const,
  scanUrls: (paths: readonly string[]) => ['scan-urls', ...paths] as const,
};
