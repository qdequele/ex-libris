import type { LibraryVisibility } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { Alert, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SettingsSwitch } from '@/components/settings-list';
import { errorMessage } from '@/lib/error-message';
import { updateMyProfile } from '@/lib/household';
import { queryClient, queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { spacing, useColors } from '@/theme';

/** "Confidentialité": what my friends see of my reading, and whether people find me by name. */
export default function PrivacyScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { profile } = useHousehold();

  const privacy = useMutation({
    mutationFn: (change: { libraryVisibility?: LibraryVisibility; discoverable?: boolean }) =>
      updateMyProfile(change),
    onMutate: async (change) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.context });
      const previous = queryClient.getQueryData(queryKeys.context);
      queryClient.setQueryData(queryKeys.context, (current: typeof previous) =>
        current && typeof current === 'object' && 'profile' in current && current.profile
          ? {
              ...current,
              profile: {
                ...current.profile,
                ...(change.libraryVisibility
                  ? { library_visibility: change.libraryVisibility }
                  : {}),
                ...(change.discoverable !== undefined ? { discoverable: change.discoverable } : {}),
              },
            }
          : current,
      );
      return { previous };
    },
    onError: (error, _value, context) => {
      queryClient.setQueryData(queryKeys.context, context?.previous);
      Alert.alert(errorMessage(error));
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.context }),
  });

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}
    >
      <Stack.Screen options={{ headerShown: true, title: strings.settings.privacy }} />
      <SettingsSwitch
        label={strings.visibility.shareActivity}
        hint={strings.visibility.shareActivityHint}
        value={profile.library_visibility !== 'private'}
        onValueChange={(on) => privacy.mutate({ libraryVisibility: on ? 'friends' : 'private' })}
      />
      <SettingsSwitch
        label={strings.visibility.discoverable}
        hint={strings.visibility.discoverableHint}
        value={profile.discoverable ?? true}
        onValueChange={(on) => privacy.mutate({ discoverable: on })}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
});
