import type { Session } from '@supabase/supabase-js';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import { queryClient } from '@/lib/query-client';
import { resetSearchClient } from '@/lib/search';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { scanReviewStore } from '@/lib/scan-decisions-store';
import { scanQueue } from '@/lib/scan-queue';
import { searchHealth } from '@/lib/search-health';
import { supabase } from '@/lib/supabase';

export type SessionStatus = 'loading' | 'signed-out' | 'signed-in';

type SessionValue = {
  status: SessionStatus;
  session: Session | null;
  signOut: () => Promise<void>;
};

const SessionContext = createContext<SessionValue | null>(null);

/** Forget everything tied to the previous user. */
function resetUserState() {
  queryClient.clear();
  resetSearchClient();
  searchHealth.markFresh();
  libraryFiltersStore.reset();
  scanQueue.reset();
  scanReviewStore.reset();
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const userId = useRef<string | null>(null);

  useEffect(() => {
    const apply = (next: Session | null) => {
      const nextUserId = next?.user.id ?? null;
      if (nextUserId !== userId.current) {
        if (userId.current !== null) resetUserState();
        userId.current = nextUserId;
      }
      setSession(next);
      setStatus(next ? 'signed-in' : 'signed-out');
    };

    supabase.auth
      .getSession()
      .then(({ data }) => apply(data.session))
      .catch(() => apply(null));

    // Do not call other supabase methods inside this callback (it runs under the auth lock).
    const { data } = supabase.auth.onAuthStateChange((_event, next) => apply(next));
    return () => data.subscription.unsubscribe();
  }, []);

  const value: SessionValue = {
    status,
    session,
    signOut: async () => {
      const { error } = await supabase.auth.signOut();
      // A failed server-side sign-out (offline) still clears the local session.
      if (error) await supabase.auth.signOut({ scope: 'local' });
    },
  };

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession must be used inside SessionProvider');
  return value;
}
