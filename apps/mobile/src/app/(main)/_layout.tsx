import { Stack } from 'expo-router';

import { useMyContext } from '@/hooks/use-my-context';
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
      </Stack>
    </HouseholdProvider>
  );
}
