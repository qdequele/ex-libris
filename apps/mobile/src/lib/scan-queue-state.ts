import type { ScanPhoto } from '@exlibris/shared';

/**
 * The on-device half of a shelf scan: each photo goes through resize → tiles → upload →
 * `scan-shelf` here, then the server takes over (`scan_photos.status`). Pure: the reducer, the
 * retry delays and the state shown on a photo chip are unit-tested; the runner lives in
 * `scan-queue.ts`.
 */

/**
 * - `queued`: waiting for the runner (photos are processed one at a time, to bound memory).
 * - `preparing`: resizing and cutting the tiles.
 * - `uploading`: sending the full photo and its tiles to Storage.
 * - `starting`: calling `scan-shelf`.
 * - `sent`: handed over to the server; the job stays only to show its thumbnail.
 * - `failed`: gave up after the retries; the user can retry.
 */
export type PhotoJobStage = 'queued' | 'preparing' | 'uploading' | 'starting' | 'sent' | 'failed';

export type PhotoJob = {
  photoId: string;
  sessionId: string;
  householdId: string;
  /** Local copy of the original photo (deleted once sent). */
  uri: string;
  /** Small local thumbnail, made while preparing (kept for the strip after sending). */
  thumbUri: string | null;
  stage: PhotoJobStage;
  /** Runs started (the first run counts). */
  attempts: number;
  error: string | null;
  /** Uploaded files out of the total (full photo + tiles), while uploading. */
  progress: { done: number; total: number } | null;
  createdAt: number;
};

export type QueueState = { jobs: PhotoJob[] };

export type QueueAction =
  | { type: 'enqueue'; job: PhotoJob }
  | { type: 'hydrate'; jobs: PhotoJob[] }
  | { type: 'stage'; photoId: string; stage: PhotoJobStage }
  | { type: 'progress'; photoId: string; done: number; total: number }
  | { type: 'thumb'; photoId: string; thumbUri: string }
  | { type: 'fail'; photoId: string; error: string }
  | { type: 'retry'; photoId: string }
  | { type: 'remove'; photoId: string }
  | { type: 'removeSession'; sessionId: string }
  | { type: 'reset' };

export const EMPTY_QUEUE: QueueState = { jobs: [] };

function patch(state: QueueState, photoId: string, change: Partial<PhotoJob>): QueueState {
  let changed = false;
  const jobs = state.jobs.map((job) => {
    if (job.photoId !== photoId) return job;
    changed = true;
    return { ...job, ...change };
  });
  return changed ? { jobs } : state;
}

export function queueReducer(state: QueueState, action: QueueAction): QueueState {
  switch (action.type) {
    case 'enqueue':
      if (state.jobs.some((job) => job.photoId === action.job.photoId)) return state;
      return { jobs: [...state.jobs, action.job] };
    case 'hydrate': {
      // A job interrupted mid-run (app killed) starts over; a sent job has nothing left to do.
      const known = new Set(state.jobs.map((job) => job.photoId));
      const restored = action.jobs
        .filter((job) => !known.has(job.photoId) && job.stage !== 'sent')
        .map((job) =>
          job.stage === 'failed' ? job : { ...job, stage: 'queued' as const, progress: null },
        );
      return restored.length > 0 ? { jobs: [...state.jobs, ...restored] } : state;
    }
    case 'stage': {
      const job = state.jobs.find((j) => j.photoId === action.photoId);
      if (!job) return state;
      const starting = action.stage === 'preparing' && job.stage === 'queued';
      return patch(state, action.photoId, {
        stage: action.stage,
        attempts: starting ? job.attempts + 1 : job.attempts,
        error: null,
        progress: action.stage === 'uploading' ? job.progress : null,
      });
    }
    case 'progress':
      return patch(state, action.photoId, {
        progress: { done: action.done, total: action.total },
      });
    case 'thumb':
      return patch(state, action.photoId, { thumbUri: action.thumbUri });
    case 'fail':
      return patch(state, action.photoId, {
        stage: 'failed',
        error: action.error,
        progress: null,
      });
    case 'retry': {
      const job = state.jobs.find((j) => j.photoId === action.photoId);
      if (!job || job.stage !== 'failed') return state;
      return patch(state, action.photoId, { stage: 'queued', error: null });
    }
    case 'remove': {
      const jobs = state.jobs.filter((job) => job.photoId !== action.photoId);
      return jobs.length === state.jobs.length ? state : { jobs };
    }
    case 'removeSession': {
      const jobs = state.jobs.filter((job) => job.sessionId !== action.sessionId);
      return jobs.length === state.jobs.length ? state : { jobs };
    }
    case 'reset':
      return EMPTY_QUEUE;
  }
}

/** The next job to run: the oldest queued one. */
export function nextQueuedJob(state: QueueState): PhotoJob | null {
  return state.jobs.find((job) => job.stage === 'queued') ?? null;
}

/** True while some photo of the session is still on the device side. */
export function hasActiveJobs(state: QueueState, sessionId: string): boolean {
  return state.jobs.some(
    (job) => job.sessionId === sessionId && job.stage !== 'sent' && job.stage !== 'failed',
  );
}

/** Jobs worth saving across launches: everything not yet handed over to the server. */
export function persistableJobs(state: QueueState): PhotoJob[] {
  return state.jobs.filter((job) => job.stage !== 'sent');
}

/**
 * Delay before retry `attempt` (1-based): exponential backoff with a cap, plus up to 20 %
 * jitter (`random` in 0..1, injectable for tests).
 */
export function backoffDelay(attempt: number, random: number = Math.random()): number {
  const base = Math.min(500 * 2 ** Math.max(0, attempt - 1), 8000);
  return Math.round(base * (1 + 0.2 * random));
}

// ---------------------------------------------------------------------------------------------
// What a photo chip shows
// ---------------------------------------------------------------------------------------------

/** préparation, envoi, analyse, terminé, erreur. */
export type PhotoDisplayState = 'preparing' | 'uploading' | 'analysing' | 'done' | 'error';

export type PhotoDisplay = {
  state: PhotoDisplayState;
  /**
   * How to retry an error: `local` re-runs the on-device job, `server` calls `scan-shelf` again,
   * null when not in error.
   */
  retry: 'local' | 'server' | null;
  error: string | null;
};

/**
 * Combines the device job (if any) and the server row (if any). The device job wins until it
 * has handed the photo over; then the server status tells the rest.
 */
export function photoDisplay(
  job: Pick<PhotoJob, 'stage' | 'error'> | undefined,
  server: Pick<ScanPhoto, 'status' | 'error'> | undefined,
): PhotoDisplay {
  if (job && job.stage !== 'sent') {
    switch (job.stage) {
      case 'queued':
      case 'preparing':
        return { state: 'preparing', retry: null, error: null };
      case 'uploading':
      case 'starting':
        return { state: 'uploading', retry: null, error: null };
      case 'failed':
        return { state: 'error', retry: 'local', error: job.error };
    }
  }
  if (!server) {
    // Sent but the row is not loaded yet: the server is about to analyse it.
    return { state: job ? 'analysing' : 'error', retry: job ? null : 'server', error: null };
  }
  switch (server.status) {
    case 'uploaded':
    case 'processing':
      return { state: 'analysing', retry: null, error: null };
    case 'done':
      return { state: 'done', retry: null, error: null };
    case 'error':
      return { state: 'error', retry: 'server', error: server.error };
  }
}

/** True when nothing of the photo is left to wait for (done, or an error waiting for the user). */
export function isSettled(display: PhotoDisplay): boolean {
  return display.state === 'done' || display.state === 'error';
}
