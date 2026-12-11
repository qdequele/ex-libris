import { LIBRARY_VISIBILITIES, type LibraryVisibility } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { ChoiceList } from '@/components/choice-list';
import { SettingsRow, SettingsSection } from '@/components/settings-list';
import { useMyContext } from '@/hooks/use-my-context';
import { errorMessage } from '@/lib/error-message';
import { updateMyProfile } from '@/lib/household';
import { queryClient, queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { useSession } from '@/providers/session';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

export default function SettingsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { session, signOut } = useSession();
  const { profile, household, me, isOwner } = useHousehold();
  const { data: context } = useMyContext();
  const libraries = context?.households.length ?? 1;
  const members = household.members.filter((member) => !member.is_managed).length;

  const visibility = useMutation({
    mutationFn: (value: LibraryVisibility) => updateMyProfile({ libraryVisibility: value }),
    onMutate: async (value) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.context });
      const previous = queryClient.getQueryData(queryKeys.context);
      queryClient.setQueryData(queryKeys.context, (current: typeof previous) =>
        current && typeof current === 'object' && 'profile' in current && current.profile
          ? { ...current, profile: { ...current.profile, library_visibility: value } }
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

  function confirmSignOut() {
    Alert.alert(strings.settings.signOutTitle, strings.settings.signOutMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.settings.signOut, style: 'destructive', onPress: () => void signOut() },
    ]);
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      contentContainerStyle={[
        styles.content,
        { paddingTop: insets.top + spacing.lg, paddingBottom: insets.bottom + spacing.xxl * 2 },
      ]}
    >
      <Text style={[typography.display, { color: colors.ink }]} accessibilityRole="header">
        {strings.settings.title}
      </Text>

      <SettingsSection title={strings.settings.household}>
        <SettingsRow
          label={strings.settings.householdName}
          value={household.name}
          onPress={
            isOwner
              ? () =>
                  router.push({
                    pathname: '/edit-name',
                    params: { kind: 'household', id: household.id, name: household.name },
                  })
              : undefined
          }
          actionLabel={strings.settings.rename}
        />
        <SettingsRow
          label={strings.members.title}
          value={`${strings.libraries.members(members)} · ${strings.settings.sharingHint}`}
          onPress={() => router.push('/settings/library')}
        />
        <SettingsRow
          label={strings.readings.title}
          value={strings.settings.readingsHint}
          onPress={() => router.push('/readings')}
        />
        <SettingsRow
          label={strings.libraries.title}
          value={strings.settings.librariesCount(libraries)}
          onPress={() => router.push('/libraries')}
        />
      </SettingsSection>

      <SettingsSection title={strings.settings.visibility} hint={strings.settings.visibilityHint}>
        <ChoiceList
          choices={LIBRARY_VISIBILITIES.map((value) => ({
            value,
            label: strings.settings.visibilityOptions[value],
            description: strings.settings.visibilityDescriptions[value],
          }))}
          selected={profile.library_visibility}
          onSelect={(value) => visibility.mutate(value)}
        />
      </SettingsSection>

      <SettingsSection title={strings.settings.account}>
        <SettingsRow
          label={strings.settings.displayName}
          value={profile.display_name}
          onPress={() =>
            router.push({
              pathname: '/edit-name',
              params: { kind: 'account', id: me.id, name: profile.display_name },
            })
          }
          actionLabel={strings.settings.rename}
        />
        <SettingsRow label={strings.settings.email} value={session?.user.email ?? '—'} />
        <Button label={strings.settings.signOut} variant="danger" onPress={confirmSignOut} />
      </SettingsSection>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
});
