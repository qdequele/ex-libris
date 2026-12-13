import type { CommitScanSessionResult, ScanItem, ScanPhoto } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';

import { afterLibraryWrite } from '@/hooks/use-library-writes';
import { attachSpineCovers } from '@/lib/custom-covers';
import { queryClient, queryKeys } from '@/lib/query-client';
import { commitScanSession } from '@/lib/scan-api';
import { scanReviewStore } from '@/lib/scan-decisions-store';
import { scanQueue } from '@/lib/scan-queue';
import { buildDecisionsPayload, cleanLocation, type Decisions } from '@/lib/scan-review';
import { useHousehold } from '@/providers/household';

export type CommitInput = {
  items: readonly ScanItem[];
  decisions: Decisions;
  photos: readonly ScanPhoto[];
  location: string;
};

/**
 * Adds the books of a shelf scan to the library (`commit_scan_session`), then forgets the
 * session's local state and refreshes the library. Shared by the scan result and the review.
 */
export function useCommitScan(
  sessionId: string,
  onDone: (result: CommitScanSessionResult, location: string | null) => void,
) {
  const { household } = useHousehold();
  return useMutation({
    mutationFn: async ({ items, decisions, photos, location }: CommitInput) => {
      // Books saved hors catalogue get their spine, cut from the shelf photo, as cover.
      const payload = await attachSpineCovers(
        household.id,
        buildDecisionsPayload(items, decisions),
        items,
        photos,
      );
      const result = await commitScanSession(sessionId, cleanLocation(location), payload);
      return { result, location: cleanLocation(location) };
    },
    onSuccess: ({ result, location }) => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      scanQueue.forgetSession(sessionId);
      scanReviewStore.forget(sessionId);
      void queryClient.invalidateQueries({ queryKey: queryKeys.library(household.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.openScans(household.id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.locations(household.id) });
      void afterLibraryWrite(household.id);
      onDone(result, location);
    },
  });
}
