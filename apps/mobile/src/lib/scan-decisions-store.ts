import AsyncStorage from '@react-native-async-storage/async-storage';

import type { Decisions, LocalDecision } from './scan-review';

/**
 * The review choices of each scan session (decisions per item and the session location), kept
 * on the device until the session is committed, so a review can be left and resumed.
 */

export type SessionReview = {
  decisions: Decisions;
  /** Null until the user types or picks one. */
  location: string | null;
};

const EMPTY: SessionReview = { decisions: {}, location: null };
const key = (sessionId: string) => `exlibris.scanReview.${sessionId}`;

const reviews = new Map<string, SessionReview>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function save(sessionId: string, review: SessionReview) {
  reviews.set(sessionId, review);
  emit();
  AsyncStorage.setItem(key(sessionId), JSON.stringify(review)).catch((error: unknown) =>
    console.warn('Could not save the scan review', error),
  );
}

export const scanReviewStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  get(sessionId: string): SessionReview {
    return reviews.get(sessionId) ?? EMPTY;
  },

  /** Reads the saved review of a session once. */
  load(sessionId: string): Promise<void> {
    let promise = loading.get(sessionId);
    if (!promise) {
      promise = AsyncStorage.getItem(key(sessionId))
        .then((raw) => {
          if (!raw || reviews.has(sessionId)) return;
          const parsed = JSON.parse(raw) as Partial<SessionReview>;
          reviews.set(sessionId, {
            decisions: parsed.decisions ?? {},
            location: typeof parsed.location === 'string' ? parsed.location : null,
          });
          emit();
        })
        .catch((error: unknown) => console.warn('Could not read the scan review', error));
      loading.set(sessionId, promise);
    }
    return promise;
  },

  decide(sessionId: string, itemId: string, decision: LocalDecision | null) {
    const current = scanReviewStore.get(sessionId);
    const decisions = { ...current.decisions };
    if (decision) decisions[itemId] = decision;
    else delete decisions[itemId];
    save(sessionId, { ...current, decisions });
  },

  setLocation(sessionId: string, location: string) {
    save(sessionId, { ...scanReviewStore.get(sessionId), location });
  },

  forget(sessionId: string) {
    reviews.delete(sessionId);
    loading.delete(sessionId);
    emit();
    AsyncStorage.removeItem(key(sessionId)).catch(() => undefined);
  },

  /** Sign-out: drops the in-memory reviews (saved ones are keyed by session, never shown). */
  reset() {
    reviews.clear();
    loading.clear();
    emit();
  },
};
