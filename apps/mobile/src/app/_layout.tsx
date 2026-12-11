import '@/lib/env'; // Validate the environment before anything else renders.

import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';

import { useMyContext } from '@/hooks/use-my-context';
import { needsOnboarding } from '@/lib/onboarding';
import { queryClient } from '@/lib/query-client';
import { SessionProvider, useSession } from '@/providers/session';
import { useColors } from '@/theme';

// Keep the splash screen until we know whether someone is signed in.
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionProvider>
        <StatusBar style="dark" />
        <RootNavigator />
      </SessionProvider>
    </QueryClientProvider>
  );
}

function RootNavigator() {
  const colors = useColors();
  const { status } = useSession();
  const signedIn = status === 'signed-in';
  const context = useMyContext(signedIn);

  const hasContext = !!context.data?.profile && context.data.households.length > 0;
  const firstRun = context.data?.profile ? needsOnboarding(context.data.profile) : false;
  const ready = status === 'signed-out' || (signedIn && !context.isPending);

  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  return (
    <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}>
      <Stack.Protected guard={status === 'signed-out'}>
        <Stack.Screen name="(auth)" />
      </Stack.Protected>
      <Stack.Protected guard={status === 'loading' || (signedIn && !hasContext)}>
        <Stack.Screen name="loading" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn && hasContext && firstRun}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn && hasContext && !firstRun}>
        <Stack.Screen name="(main)" />
      </Stack.Protected>
    </Stack>
  );
}
