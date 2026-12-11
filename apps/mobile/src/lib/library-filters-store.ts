import { DEFAULT_FILTERS, type LibraryFilters } from './library-filters';

/**
 * Filters of "Ma bibliothèque", shared by the library screen and the filter sheet. Kept for
 * the session only. A tiny external store for `useSyncExternalStore`.
 */
let filters: LibraryFilters = DEFAULT_FILTERS;
const listeners = new Set<() => void>();

export const libraryFiltersStore = {
  get: () => filters,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  update(changes: Partial<LibraryFilters>) {
    filters = { ...filters, ...changes };
    listeners.forEach((listener) => listener());
  },
  reset() {
    filters = DEFAULT_FILTERS;
    listeners.forEach((listener) => listener());
  },
};
