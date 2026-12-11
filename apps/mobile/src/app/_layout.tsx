import '@/lib/env'; // Validate the environment before anything else renders.

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useColors } from '@/theme';

const queryClient = new QueryClient();

export default function RootLayout() {
  const colors = useColors();

  return (
    <QueryClientProvider client={queryClient}>
      <StatusBar style="dark" />
      <Stack
        screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}
      />
    </QueryClientProvider>
  );
}
