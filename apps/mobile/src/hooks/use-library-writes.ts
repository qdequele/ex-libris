import { syncLibraryIndex } from '@/lib/copies';
import type { LibraryResult } from '@/lib/library';
import type { LibraryItem } from '@/lib/library-docs';
import { queryClient, queryKeys } from '@/lib/query-client';

/**
 * After a write that changes the library: push it to Meilisearch (`sync-library`), then
 * refresh everything derived from the library. Not awaited by the UI: optimistic updates
 * already show the change.
 */
export function afterLibraryWrite(householdId: string): Promise<void> {
  return syncLibraryIndex()
    .then(() => queryClient.invalidateQueries({ queryKey: queryKeys.library(householdId) }))
    .catch(() => undefined);
}

/** Applies `update` to every cached library list of the household; returns a rollback. */
export function updateCachedLibrary(
  householdId: string,
  update: (items: LibraryItem[]) => LibraryItem[],
): () => void {
  const key = queryKeys.libraryList(householdId);
  const previous = queryClient.getQueriesData<LibraryResult>({ queryKey: key });
  queryClient.setQueriesData<LibraryResult>({ queryKey: key }, (result) =>
    result ? { ...result, items: update(result.items) } : result,
  );
  return () => {
    for (const [queryKey, data] of previous) queryClient.setQueryData(queryKey, data);
  };
}
