/**
 * Whether the library index can be trusted. When a write could not be pushed to Meilisearch
 * (the `sync-library` call failed or timed out), the index misses that change: the library
 * then reads from Postgres until a later sync succeeds.
 *
 * A tiny external store (for `useSyncExternalStore`), pure so it is unit-tested.
 */

export type SearchHealth = { indexStale: boolean };

export function createSearchHealthStore() {
  let state: SearchHealth = { indexStale: false };
  const listeners = new Set<() => void>();
  const set = (next: SearchHealth) => {
    if (next.indexStale === state.indexStale) return;
    state = next;
    listeners.forEach((listener) => listener());
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    markStale: () => set({ indexStale: true }),
    markFresh: () => set({ indexStale: false }),
  };
}

export const searchHealth = createSearchHealthStore();
