import { useEffect, useState } from 'react';

import { readPreference, writePreference } from '@/lib/preferences';

/** A string preference stored on the device, with a default until it is read. */
export function usePreference<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(fallback);

  useEffect(() => {
    let cancelled = false;
    void readPreference(key).then((stored) => {
      if (!cancelled && stored !== null && (allowed as readonly string[]).includes(stored)) {
        setValue(stored as T);
      }
    });
    return () => {
      cancelled = true;
    };
    // `allowed` is a constant list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return [
    value,
    (next: T) => {
      setValue(next);
      void writePreference(key, next);
    },
  ];
}
