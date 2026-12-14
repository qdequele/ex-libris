import '@/lib/env'; // Validate the environment before anything else renders.

import { QueryClientProvider } from '@tanstack/react-query';
import { useFonts } from 'expo-font';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';

import { Hello } from '@/components/hello';

import { useMyContext } from '@/hooks/use-my-context';
import { needsOnboarding } from '@/lib/onboarding';
import { queryClient } from '@/lib/query-client';
import { SessionProvider, useSession } from '@/providers/session';
import { fontAssets, useColors } from '@/theme';

// Keep the splash screen until the fonts are in and we know whether someone is signed in.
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
  const firstRun = context.data ? needsOnboarding(context.data) : false;
  // A font that fails to load falls back to the system font: never block start-up on it.
  const [fontsLoaded, fontError] = useFonts(fontAssets);
  const fontsReady = fontsLoaded || fontError !== null;
  const ready = fontsReady && (status === 'signed-out' || (signedIn && !context.isPending));

  // The welcome plays once per launch, right after the native splash.
  const [welcomed, setWelcomed] = useState(false);

  useEffect(() => {
    if (ready) SplashScreen.hide();
  }, [ready]);

  // Text rendered before the fonts arrive would flash in the system font.
  if (!fontsReady) return null;

  return (
    <>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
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
      {ready && !welcomed ? <Hello onDone={() => setWelcomed(true)} /> : null}
    </>
  );
}
