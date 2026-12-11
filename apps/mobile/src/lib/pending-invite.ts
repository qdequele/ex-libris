import { readPreference, writePreference } from './preferences';

/**
 * An invitation link opened before the app could show it (signed out, onboarding, cold start):
 * the token waits here until the main screens open the join sheet. Kept in memory, and on the
 * device as a best effort so it survives the sign-in round trip through the mail app.
 */
const STORAGE_KEY = 'exlibris.pendingInvite';

let pending: string | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

export const pendingInvite = {
  get: () => pending,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  set(token: string) {
    pending = token;
    void writePreference(STORAGE_KEY, token);
    emit();
  },
  /** Returns the waiting token once, and forgets it. */
  take(): string | null {
    const token = pending;
    if (token !== null) {
      pending = null;
      void writePreference(STORAGE_KEY, '');
      emit();
    }
    return token;
  },
  /** Reads a token left by a previous run of the app. */
  async restore(): Promise<void> {
    if (pending !== null) return;
    const stored = await readPreference(STORAGE_KEY);
    if (stored) {
      pending = stored;
      emit();
    }
  },
};
