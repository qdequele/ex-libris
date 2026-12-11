import { router, Stack } from 'expo-router';
import { useEffect } from 'react';

import { useMyContext } from '@/hooks/use-my-context';
import { takePendingScanStart } from '@/lib/onboarding';
import { scanQueue } from '@/lib/scan-queue';
import { activeHouseholdOf, HouseholdProvider } from '@/providers/household';
import { useColors } from '@/theme';

/**
 * Signed-in and onboarded: the tabs, plus the sheets opened from several tabs. The household
 * provider gives every screen below a non-null household and active profile.
 */
export default function MainLayout() {
  const colors = useColors();
  const { data: context } = useMyContext();
  const household = context ? activeHouseholdOf(context) : null;
  const ready = !!context?.profile && !!household;

  useEffect(() => {
    if (!ready) return;
    // Shelf photos left in the queue by a previous run of the app are sent again.
    scanQueue.start();
    // "Commencer le scan" at the end of the onboarding.
    if (takePendingScanStart()) router.push('/scan-capture');
  }, [ready]);

  // Briefly null while signing out, before the root navigator unmounts this group.
  if (!context?.profile || !household) return null;

  const sheet = {
    presentation: 'formSheet',
    sheetAllowedDetents: 'fitToContents',
    sheetGrabberVisible: true,
    sheetCornerRadius: 20,
    contentStyle: { backgroundColor: colors.paperRaised },
  } as const;

  return (
    <HouseholdProvider profile={context.profile} household={household}>
      <Stack
        screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.paper } }}
      >
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="profiles" options={sheet} />
        <Stack.Screen name="add-confirm" options={sheet} />
        <Stack.Screen name="edit-name" options={sheet} />
        <Stack.Screen name="library-filter" options={sheet} />
        <Stack.Screen name="scan-capture" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen
          name="scan-review"
          options={{
            headerShown: true,
            title: '',
            headerStyle: { backgroundColor: colors.paper },
            headerTintColor: colors.wood,
            headerShadowVisible: false,
            headerBackButtonDisplayMode: 'minimal',
          }}
        />
        <Stack.Screen name="scan-item" options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }} />
        <Stack.Screen name="scan-add" options={{ ...sheet, sheetAllowedDetents: [0.7, 1] }} />
        <Stack.Screen name="scan-photo" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen name="scan-summary" options={{ gestureEnabled: false }} />
        <Stack.Screen name="photo-search" options={{ presentation: 'fullScreenModal' }} />
      </Stack>
    </HouseholdProvider>
  );
}
