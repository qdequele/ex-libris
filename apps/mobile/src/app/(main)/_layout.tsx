import { router, Stack } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';

import { useMyContext } from '@/hooks/use-my-context';
import { takePendingScanStart } from '@/lib/onboarding';
import { pendingInvite } from '@/lib/pending-invite';
import { scanQueue } from '@/lib/scan-queue';
import { activeHouseholdOf, HouseholdProvider } from '@/providers/household';
import { radius, typography, useColors } from '@/theme';

// Without it the first route in alphabetical order (accept-request) would open first.
export const unstable_settings = { anchor: 'library' };

/**
 * Signed-in and onboarded: one stack, no tab bar. The library is the home screen; Ajouter opens
 * as a modal from its top bar, Profil (the settings, Mes prêts, Amis) is pushed from the avatar.
 * The household provider gives every screen below a non-null household and active profile.
 */
export default function MainLayout() {
  const colors = useColors();
  const { data: context } = useMyContext();
  const household = context ? activeHouseholdOf(context) : null;
  const ready = !!context?.profile && !!household;
  const invite = useSyncExternalStore(pendingInvite.subscribe, pendingInvite.get);

  useEffect(() => {
    if (!ready) return;
    // Shelf photos left in the queue by a previous run of the app are sent again.
    scanQueue.start();
    // "Commencer le scan" at the end of the onboarding.
    if (takePendingScanStart()) router.push('/scan-capture');
    void pendingInvite.restore();
  }, [ready]);

  // An invitation link opened before or while the app was running.
  useEffect(() => {
    if (!ready || invite === null) return;
    const token = pendingInvite.take();
    if (token) router.push({ pathname: '/join', params: { token } });
  }, [ready, invite]);

  // Briefly null while signing out, before the root navigator unmounts this group.
  if (!context?.profile || !household) return null;

  const sheet = {
    presentation: 'formSheet',
    sheetAllowedDetents: 'fitToContents',
    sheetGrabberVisible: true,
    sheetCornerRadius: radius.lg,
    contentStyle: { backgroundColor: colors.surface },
  } as const;

  const pushed = {
    headerShown: true,
    headerStyle: { backgroundColor: colors.bg },
    headerTintColor: colors.accent,
    headerTitleStyle: { fontFamily: typography.title.fontFamily, color: colors.text },
    headerShadowVisible: false,
    headerBackButtonDisplayMode: 'minimal',
  } as const;

  return (
    <HouseholdProvider profile={context.profile} household={household}>
      <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="library" />
        <Stack.Screen name="add" options={{ presentation: 'modal' }} />
        {/* Profil and Mes prêts are plain screens of this stack, so they get the back button. */}
        <Stack.Screen name="settings/index" options={{ ...pushed, title: '' }} />
        <Stack.Screen name="settings/library" options={pushed} />
        <Stack.Screen name="settings/privacy" options={pushed} />
        <Stack.Screen name="loans/index" options={{ ...pushed, title: '' }} />
        <Stack.Screen name="loans/[copyId]" options={pushed} />
        <Stack.Screen name="profiles" options={sheet} />
        <Stack.Screen name="add-confirm" options={sheet} />
        <Stack.Screen name="edit-name" options={sheet} />
        <Stack.Screen name="library-filter" options={sheet} />
        <Stack.Screen name="libraries" options={sheet} />
        {/* Fixed detents: the sheet keeps its height while the code turns into a preview. */}
        <Stack.Screen name="join" options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }} />
        <Stack.Screen name="invite-share" options={sheet} />
        <Stack.Screen name="lend" options={{ ...sheet, sheetAllowedDetents: [0.8, 1] }} />
        <Stack.Screen name="transfer-ownership" options={sheet} />
        <Stack.Screen name="move-copy" options={sheet} />
        <Stack.Screen name="accept-request" options={sheet} />
        <Stack.Screen name="friend-book" options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }} />
        <Stack.Screen name="friends" options={pushed} />
        <Stack.Screen name="friend-add" options={pushed} />
        <Stack.Screen name="friend/[userId]" options={pushed} />
        <Stack.Screen name="friend-library/[householdId]" options={pushed} />
        <Stack.Screen name="readings" options={pushed} />
        <Stack.Screen name="lists/index" options={pushed} />
        <Stack.Screen name="lists/[listId]" options={pushed} />
        <Stack.Screen name="list-pick" options={pushed} />
        <Stack.Screen name="wishlist" options={pushed} />
        <Stack.Screen name="friend-wishlist" options={pushed} />
        <Stack.Screen name="list-edit" options={sheet} />
        <Stack.Screen name="list-add" options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }} />
        <Stack.Screen name="scan-capture" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen
          name="scan-review"
          options={{
            headerShown: true,
            title: '',
            headerStyle: { backgroundColor: colors.bg },
            headerTintColor: colors.accent,
            headerShadowVisible: false,
            headerBackButtonDisplayMode: 'minimal',
          }}
        />
        <Stack.Screen name="scan-item" options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }} />
        <Stack.Screen name="scan-add" options={{ ...sheet, sheetAllowedDetents: [0.7, 1] }} />
        <Stack.Screen name="scan-photo" options={{ presentation: 'fullScreenModal' }} />
        <Stack.Screen name="scan-result" options={{ gestureEnabled: false }} />
        <Stack.Screen name="scan-summary" options={{ gestureEnabled: false }} />
        <Stack.Screen name="photo-search" options={{ presentation: 'fullScreenModal' }} />
      </Stack>
    </HouseholdProvider>
  );
}
