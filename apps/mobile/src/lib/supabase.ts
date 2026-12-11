import type { Database } from '@exlibris/shared';
import { createClient, processLock } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState, Platform } from 'react-native';

import { createChunkedStorage } from './chunked-storage';
import { env } from './env';

/**
 * The session lives in the iOS keychain (expo-secure-store), split into chunks because a
 * session is larger than what one keychain item should hold.
 */
const sessionStorage = createChunkedStorage({
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) =>
    SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    }),
  removeItem: (key) => SecureStore.deleteItemAsync(key),
});

export const supabase = createClient<Database>(
  env.EXPO_PUBLIC_SUPABASE_URL,
  env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  {
    auth: {
      storage: sessionStorage,
      storageKey: 'exlibris.auth',
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      lock: processLock,
    },
  },
);

/**
 * Refresh the access token only while the app is in the foreground: timers do not run in the
 * background, and a refresh on return to the foreground picks up an expired token right away.
 */
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void supabase.auth.startAutoRefresh();
    } else {
      void supabase.auth.stopAutoRefresh();
    }
  });
}
