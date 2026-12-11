import type { ScanPhoto } from '@exlibris/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

import { queryClient, queryKeys } from '@/lib/query-client';
import {
  fetchOpenScanSessions,
  fetchScanSessionBundle,
  signScanPaths,
  type ScanSessionBundle,
} from '@/lib/scan-api';
import { scanReviewStore } from '@/lib/scan-decisions-store';
import { scanQueue } from '@/lib/scan-queue';
import { hasActiveJobs, photoDisplay, type PhotoJob } from '@/lib/scan-queue-state';
import { supabase } from '@/lib/supabase';

export function useScanQueue() {
  return useSyncExternalStore(scanQueue.subscribe, scanQueue.get);
}

/** The device jobs of one session, in shooting order. */
export function useSessionJobs(sessionId: string | null): PhotoJob[] {
  const queue = useScanQueue();
  return sessionId ? queue.jobs.filter((job) => job.sessionId === sessionId) : [];
}

export function useScanReview(sessionId: string) {
  useEffect(() => {
    void scanReviewStore.load(sessionId);
  }, [sessionId]);
  return useSyncExternalStore(scanReviewStore.subscribe, () => scanReviewStore.get(sessionId));
}

export function useOpenScanSessions(householdId: string) {
  return useQuery({
    queryKey: queryKeys.openScans(householdId),
    queryFn: ({ signal }) => fetchOpenScanSessions(householdId, signal),
    staleTime: 10 * 1000,
    // The scan backend may be down: the Add screen must keep working without this list.
    retry: false,
  });
}

const POLL_FAST_MS = 2500;
const POLL_SLOW_MS = 10_000;

function isAnalysing(photo: ScanPhoto) {
  return photo.status === 'uploaded' || photo.status === 'processing';
}

/**
 * A scan session with its photos and items, kept up to date while photos are analysed:
 * Supabase Realtime on `scan_photos` and `scan_items` of the session, with polling as a
 * fallback (fast while Realtime is not connected), and a refresh when the app comes back to the
 * foreground. `live: false` (sheets over a live screen) only reads the shared cache.
 */
export function useScanSession(sessionId: string, { live = true }: { live?: boolean } = {}) {
  const instance = useId();
  const [realtime, setRealtime] = useState(false);
  const [channelKey, setChannelKey] = useState(0);
  const queue = useScanQueue();
  const deviceBusy = hasActiveJobs(queue, sessionId);
  const sentCount = queue.jobs.filter(
    (job) => job.sessionId === sessionId && job.stage === 'sent',
  ).length;

  const query = useQuery({
    queryKey: queryKeys.scanSession(sessionId),
    queryFn: ({ signal }) => fetchScanSessionBundle(sessionId, signal),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => {
      if (!live) return false;
      const data = q.state.data as ScanSessionBundle | undefined;
      const status = data?.session?.status;
      if (status === 'completed' || status === 'cancelled') return false;
      const busy = deviceBusy || (data?.photos.some(isAnalysing) ?? false);
      if (!busy) return realtime ? false : POLL_SLOW_MS * 3;
      return realtime ? POLL_SLOW_MS : POLL_FAST_MS;
    },
  });

  // A photo handed over to the server: its row and status are worth reading now.
  useEffect(() => {
    if (sentCount > 0) {
      void queryClient.invalidateQueries({ queryKey: queryKeys.scanSession(sessionId) });
    }
  }, [sentCount, sessionId]);

  // Realtime: any change of the session's photos or items refreshes the bundle (debounced).
  useEffect(() => {
    if (!live) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void queryClient.invalidateQueries({ queryKey: queryKeys.scanSession(sessionId) });
      }, 300);
    };
    const filter = `session_id=eq.${sessionId}`;
    const channel = supabase
      // One channel per hook instance: a channel cannot take callbacks once subscribed.
      .channel(`scan-session:${sessionId}:${instance}:${channelKey}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'scan_photos', filter },
        refresh,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'scan_items', filter },
        refresh,
      )
      .subscribe((status) => setRealtime(status === 'SUBSCRIBED'));
    return () => {
      if (timer) clearTimeout(timer);
      setRealtime(false);
      void supabase.removeChannel(channel);
    };
  }, [sessionId, channelKey, instance, live]);

  // Back to the foreground: refresh, and reconnect Realtime (the socket may have been closed).
  const wasBackground = useRef(false);
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active' && wasBackground.current) {
        wasBackground.current = false;
        setChannelKey((key) => key + 1);
        void queryClient.invalidateQueries({ queryKey: queryKeys.scanSession(sessionId) });
        scanQueue.start();
      } else if (state === 'background') {
        wasBackground.current = true;
      }
    });
    return () => subscription.remove();
  }, [sessionId]);

  return { ...query, realtime };
}

/** Signed URLs of private scan images (valid an hour, refreshed before). */
export function useScanUrls(paths: readonly string[]) {
  const sorted = [...new Set(paths)].sort();
  return useQuery({
    queryKey: queryKeys.scanUrls(sorted),
    queryFn: () => signScanPaths(sorted),
    enabled: sorted.length > 0,
    staleTime: 45 * 60 * 1000,
    placeholderData: keepPreviousData,
  });
}

export type SessionPhoto = {
  photoId: string;
  /** Local image (thumbnail or original) while the device still has it. */
  localUri: string | null;
  /** Storage path of the full photo once its row exists. */
  storagePath: string | null;
  size: { width: number; height: number } | null;
  display: ReturnType<typeof photoDisplay>;
  progress: PhotoJob['progress'];
};

/** The photos of a session as the user sees them: device jobs first known, then server rows. */
export function mergeSessionPhotos(jobs: PhotoJob[], photos: ScanPhoto[]): SessionPhoto[] {
  const byId = new Map(photos.map((photo) => [photo.id, photo]));
  const seen = new Set<string>();
  const merged: SessionPhoto[] = [];
  const push = (photoId: string, job: PhotoJob | undefined, row: ScanPhoto | undefined) => {
    seen.add(photoId);
    merged.push({
      photoId,
      localUri: job?.thumbUri ?? (job && job.stage !== 'sent' ? job.uri : null),
      storagePath: row?.storage_path ?? null,
      size: row?.width && row.height ? { width: row.width, height: row.height } : null,
      display: photoDisplay(job, row),
      progress: job?.progress ?? null,
    });
  };
  for (const photo of photos)
    push(
      photo.id,
      jobs.find((job) => job.photoId === photo.id),
      photo,
    );
  for (const job of jobs) if (!seen.has(job.photoId)) push(job.photoId, job, byId.get(job.photoId));
  return merged;
}
