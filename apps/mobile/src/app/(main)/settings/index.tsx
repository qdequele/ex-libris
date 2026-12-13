import type { LibraryVisibility } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { ChoiceList } from '@/components/choice-list';
import { SettingsRow, SettingsSection, SettingsSwitch } from '@/components/settings-list';
import { useMyContext } from '@/hooks/use-my-context';
import { useReadingLists } from '@/hooks/use-reading-lists';
import { switchLibrary, useFriends, useLibraryCounts, useMyLoans } from '@/hooks/use-phase3';
import { useFriendRequests } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { updateMyProfile } from '@/lib/household';
import { segmentLoans } from '@/lib/loan-state';
import { allLoans } from '@/lib/loans';
import { queryClient, queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { useSession } from '@/providers/session';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/**
 * "Profil", opened from the avatar next to "+" in the library's top bar: who I am, which library
 * is active (switch, create or join one in place), my loans and friends, then the active
 * library's settings, privacy and account.
 */
export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { session, signOut } = useSession();
  const { profile, household, me, isOwner, actableMembers, activeMember } = useHousehold();
  const { data: context } = useMyContext();
  const households = context?.households ?? [household];
  const counts = useLibraryCounts(households.map((h) => h.id));
  const members = household.members.filter((member) => !member.is_managed).length;

  const friends = useFriends();
  const readingLists = useReadingLists();
  const requests = useFriendRequests();
  const incoming = requests.data?.incoming.length ?? 0;
  const loans = useMyLoans();
  const loanLists = loans.data ? segmentLoans(allLoans(loans.data)) : null;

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

  // Switching happens here, in place: the rest of the profile follows the active library.
  const change = useMutation({
    mutationFn: switchLibrary,
    onSuccess: () => void Haptics.selectionAsync(),
    onError: (error) => Alert.alert(strings.libraries.switchError, errorMessage(error)),
  });
  const libraryChoices = households.map((h) => {
    const people = h.members.filter((member) => !member.is_managed).length;
    const books = counts.data?.[h.id];
    return {
      value: h.id,
      label: h.name,
      description: [
        strings.libraries.members(people),
        books === undefined ? null : strings.libraries.books(books),
      ]
        .filter(Boolean)
        .join(' · '),
    };
  });

  function confirmSignOut() {
    Alert.alert(strings.settings.signOutTitle, strings.settings.signOutMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.settings.signOut, style: 'destructive', onPress: () => void signOut() },
    ]);
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={[
        styles.content,
        { paddingTop: spacing.sm, paddingBottom: insets.bottom + spacing.xxl * 2 },
      ]}
    >
      <View style={styles.identity}>
        <Avatar name={profile.display_name} size={72} />
        <View style={styles.identityText}>
          <Text style={[typography.kicker, { color: colors.textMuted }]}>
            {strings.settings.title}
          </Text>
          <Text
            style={[typography.heading, { color: colors.text }]}
            accessibilityRole="header"
            numberOfLines={2}
          >
            {profile.display_name}
          </Text>
          {session?.user.email ? (
            <Text style={[typography.meta, { color: colors.textFaint }]} numberOfLines={1}>
              {session.user.email}
            </Text>
          ) : null}
        </View>
      </View>

      <SettingsSection title={strings.libraries.title} hint={strings.libraries.hint}>
        <ChoiceList
          choices={libraryChoices}
          selected={change.isPending ? (change.variables ?? household.id) : household.id}
          onSelect={(id) => {
            if (id !== household.id && !change.isPending) change.mutate(id);
          }}
        />
        <View style={styles.libraryActions}>
          <Button
            label={strings.libraries.createShort}
            icon="plus"
            variant="secondary"
            style={styles.flex}
            disabled={change.isPending}
            onPress={() => router.push({ pathname: '/edit-name', params: { kind: 'new-library' } })}
          />
          <Button
            label={strings.libraries.joinShort}
            icon="ticket"
            variant="secondary"
            style={styles.flex}
            disabled={change.isPending}
            onPress={() => router.push('/join')}
          />
        </View>
      </SettingsSection>

      <SettingsSection title={strings.loans.title}>
        <SettingsRow
          label={strings.loans.kicker}
          value={
            loanLists
              ? strings.settings.loansSummary(
                  loanLists.toAnswer.length,
                  loanLists.lent.length + loanLists.borrowed.length,
                )
              : undefined
          }
          onPress={() => router.push('/loans')}
        />
      </SettingsSection>

      <SettingsSection title={strings.libraries.active}>
        {actableMembers.length > 1 ? (
          <SettingsRow
            label={strings.settings.reader}
            value={activeMember.id === me.id ? strings.profiles.you : activeMember.display_name}
            onPress={() => router.push('/profiles')}
          />
        ) : null}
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
          label={strings.lists.profileRow}
          value={
            readingLists.data ? strings.lists.profileValue(readingLists.data.length) : undefined
          }
          onPress={() => router.push('/lists')}
        />
        <SettingsRow
          label={strings.wishlist.profileRow}
          value={(() => {
            const wishlist = readingLists.data?.find((list) => list.kind === 'wishlist');
            return wishlist ? strings.wishlist.count(wishlist.items.length) : undefined;
          })()}
          onPress={() => router.push('/wishlist')}
        />
      </SettingsSection>

      <SettingsSection title={strings.friends.title}>
        <SettingsRow
          label={strings.friends.open}
          value={[
            friends.data ? strings.friends.count(friends.data.length) : null,
            incoming > 0 ? strings.settings.friendRequests(incoming) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
          onPress={() => router.push('/friends')}
        />
      </SettingsSection>

      <SettingsSection title={strings.settings.privacy}>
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
  identity: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.lg,
  },
  identityText: {
    flex: 1,
    gap: 2,
  },
  libraryActions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  flex: {
    flex: 1,
  },
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
});
