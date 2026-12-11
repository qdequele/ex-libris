import { assessLegibility, scanPhotoPath, scanTilePath } from '@exlibris/shared';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';

import { recognizeText, type TextRecognition } from '../../modules/text-recognition';
import { appErrorKind } from './errors';
import { createScanSession, insertScanPhoto, startScanShelf, uploadScanFile } from './scan-api';
import { deleteFile, prepareShelfPhoto, readBytes } from './scan-image';
import {
  backoffDelay,
  EMPTY_QUEUE,
  nextQueuedJob,
  persistableJobs,
  queueReducer,
  type PhotoJob,
  type QueueAction,
  type QueueState,
} from './scan-queue-state';

/**
 * The device side of the shelf scan: every photo taken or picked is copied to the app's
 * documents, then read by Apple's text recognition, resized, uploaded and handed to
 * `scan-shelf` in the background, one photo at a time (memory), while the user keeps shooting.
 * A photo whose titles are big enough goes whole, with its text, to one vision call; otherwise
 * (small text, no recognition in Expo Go or on Android) it is cut into tiles as before. The queue
 * survives a restart of the app (AsyncStorage + the copied originals); a failed photo never
 * blocks the others and can be retried.
 */

const STORAGE_KEY = 'exlibris.scanQueue.v1';
const QUEUE_DIRECTORY = 'scan-queue';
const MAX_TRIES = 4;

let state: QueueState = EMPTY_QUEUE;
const listeners = new Set<() => void>();
let hydrated: Promise<void> | null = null;
let running = false;
/** Sessions known to exist on the server (created by this app run). */
const createdSessions = new Set<string>();
/** Text already read at capture (the legibility check), by photo id: not read twice. */
const recognitions = new Map<string, TextRecognition | null>();

/** Whole photo with its text when the titles are big enough; tiles otherwise. */
export function sendWhole(recognition: TextRecognition | null): boolean {
  return (
    recognition !== null &&
    assessLegibility(recognition.lines, recognition.width, recognition.height).verdict === 'ok'
  );
}

function dispatch(action: QueueAction) {
  const next = queueReducer(state, action);
  if (next === state) return;
  state = next;
  listeners.forEach((listener) => listener());
  void persist();
}

async function persist() {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(persistableJobs(state)));
  } catch (error) {
    console.warn('Could not save the scan queue', error);
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Network failures, timeouts, 5xx and 429 are worth retrying; a refusal is not. */
export function isTransientError(error: unknown): boolean {
  if (appErrorKind(error) === 'network') return true;
  const status =
    typeof error === 'object' && error !== null && 'status' in error
      ? Number((error as { status: unknown }).status)
      : typeof error === 'object' && error !== null && 'statusCode' in error
        ? Number((error as { statusCode: unknown }).statusCode)
        : NaN;
  return status === 0 || status === 429 || status >= 500;
}

async function withRetry<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (error) {
      if (attempt >= MAX_TRIES || !isTransientError(error)) throw error;
      await sleep(backoffDelay(attempt));
    }
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

async function runJob(job: PhotoJob) {
  dispatch({ type: 'stage', photoId: job.photoId, stage: 'preparing' });
  let prepared: Awaited<ReturnType<typeof prepareShelfPhoto>> | null = null;
  try {
    if (!createdSessions.has(job.sessionId)) {
      await withRetry(() => createScanSession(job.sessionId, job.householdId));
      createdSessions.add(job.sessionId);
    }
    if (!new File(job.uri).exists) throw new Error('The photo file is missing');
    const recognition = recognitions.has(job.photoId)
      ? (recognitions.get(job.photoId) ?? null)
      : await recognizeText(job.uri);
    const whole = sendWhole(recognition);
    prepared = await prepareShelfPhoto(job.uri, { tiles: !whole });
    const { grid } = prepared;
    const thumbUri = await prepared.thumbnail().catch(() => null);
    if (thumbUri) dispatch({ type: 'thumb', photoId: job.photoId, thumbUri });

    await withRetry(() =>
      insertScanPhoto({
        photoId: job.photoId,
        sessionId: job.sessionId,
        width: grid.width,
        height: grid.height,
        tiles: grid.tiles.map((tile) => tile.rect),
        ocrLines: recognition && recognition.lines.length > 0 ? recognition.lines : null,
      }),
    );

    const total = 1 + grid.tiles.length;
    let done = 0;
    dispatch({ type: 'stage', photoId: job.photoId, stage: 'uploading' });
    dispatch({ type: 'progress', photoId: job.photoId, done, total });
    await prepared.forEachFile(async (file) => {
      const path =
        file.kind === 'full'
          ? scanPhotoPath(job.householdId, job.sessionId, job.photoId)
          : scanTilePath(job.householdId, job.sessionId, job.photoId, file.index);
      const bytes = await readBytes(file.uri);
      await withRetry(() => uploadScanFile(path, bytes));
      done += 1;
      dispatch({ type: 'progress', photoId: job.photoId, done, total });
    });
    prepared.release();
    prepared = null;

    dispatch({ type: 'stage', photoId: job.photoId, stage: 'starting' });
    await withRetry(() => startScanShelf(job.photoId));
    dispatch({ type: 'stage', photoId: job.photoId, stage: 'sent' });
    recognitions.delete(job.photoId);
    deleteFile(job.uri);
  } catch (error) {
    console.warn(`Scan photo ${job.photoId} failed`, error);
    dispatch({ type: 'fail', photoId: job.photoId, error: describeError(error) });
  } finally {
    prepared?.release();
  }
}

async function pump() {
  if (running) return;
  running = true;
  try {
    await hydrate();
    for (let job = nextQueuedJob(state); job; job = nextQueuedJob(state)) {
      await runJob(job);
    }
  } finally {
    running = false;
  }
}

/** Restores the jobs of a previous run of the app (once) and resumes them. */
export function hydrate(): Promise<void> {
  hydrated ??= (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const jobs = raw ? (JSON.parse(raw) as PhotoJob[]) : [];
      if (Array.isArray(jobs) && jobs.length > 0) dispatch({ type: 'hydrate', jobs });
    } catch (error) {
      console.warn('Could not restore the scan queue', error);
    }
  })();
  return hydrated;
}

function queueDirectory(): Directory {
  const directory = new Directory(Paths.document, QUEUE_DIRECTORY);
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  return directory;
}

export const scanQueue = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  /** Starts (or resumes) the queue: call when the signed-in app mounts. */
  start() {
    void pump();
  },

  /**
   * Adds a photo of the session: copies it to the app's documents (the camera and picker files
   * are temporary), then queues it. `recognition`: the text already read at capture (undefined:
   * read in the background). Returns the photo id.
   */
  async add(
    sessionId: string,
    householdId: string,
    uri: string,
    recognition?: TextRecognition | null,
  ): Promise<string> {
    const photoId = randomUUID();
    if (recognition !== undefined) recognitions.set(photoId, recognition);
    const copy = new File(queueDirectory(), `${photoId}.jpg`);
    await new File(uri).copy(copy);
    dispatch({
      type: 'enqueue',
      job: {
        photoId,
        sessionId,
        householdId,
        uri: copy.uri,
        thumbUri: null,
        stage: 'queued',
        attempts: 0,
        error: null,
        progress: null,
        createdAt: Date.now(),
      },
    });
    void pump();
    return photoId;
  },

  retry(photoId: string) {
    const job = state.jobs.find((j) => j.photoId === photoId);
    if (job && !new File(job.uri).exists) {
      // The original is gone (sent already, or cleaned by the system): nothing to retry here.
      dispatch({ type: 'remove', photoId });
      return;
    }
    dispatch({ type: 'retry', photoId });
    void pump();
  },

  /** Forgets a photo that failed on the device (its original is deleted). */
  remove(photoId: string) {
    const job = state.jobs.find((j) => j.photoId === photoId);
    if (!job || (job.stage !== 'failed' && job.stage !== 'sent')) return;
    deleteFile(job.uri);
    dispatch({ type: 'remove', photoId });
  },

  /** After the session is committed or cancelled. */
  forgetSession(sessionId: string) {
    for (const job of state.jobs) {
      if (job.sessionId === sessionId && job.stage !== 'preparing' && job.stage !== 'uploading') {
        deleteFile(job.uri);
      }
    }
    dispatch({ type: 'removeSession', sessionId });
  },

  /** Sign-out: nothing of the previous user is kept. */
  reset() {
    for (const job of state.jobs) deleteFile(job.uri);
    createdSessions.clear();
    recognitions.clear();
    dispatch({ type: 'reset' });
  },
};

/** A new session id (the session row is created with its first photo). */
export function newScanSessionId(): string {
  return randomUUID();
}
