import {
  formatInviteCode,
  rpcErrorMessage,
  type FriendsVisibility,
  type HouseholdMember,
  type MyInvite,
} from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { SettingsRow, SettingsSection, SettingsSwitch } from '@/components/settings-list';
import { afterLibrariesChanged, useMyInvites } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import { deleteManagedProfile } from '@/lib/household';
import { inviteShareParams } from '@/lib/invite-route';
import { createHouseholdInvite, revokeInvite } from '@/lib/invites';
import {
  deleteHousehold,
  leaveHousehold,
  removeHouseholdMember,
  transferOwnership,
} from '@/lib/libraries';
import { queryClient, queryKeys } from '@/lib/query-client';
import { setFriendsVisibility } from '@/lib/social';
import { useHousehold } from '@/providers/household';
import { formatDate, strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

function editName(kind: 'member' | 'new-member' | 'account', id?: string, name?: string) {
  router.push({ pathname: '/edit-name', params: { kind, id, name } });
}

/** "Membres et partage" of the active library: members, invitations, profiles, leaving. */
export default function LibraryMembersScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { profile, household, me, isOwner } = useHousehold();
  const accounts = household.members.filter((member) => !member.is_managed);

  // Owner only: whether the friends of the members see this library.
  const friendsVisibility = useMutation({
    mutationFn: (value: FriendsVisibility) => setFriendsVisibility(household.id, value),
    onError: (error) => Alert.alert(errorMessage(error)),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.context }),
        queryClient.invalidateQueries({ queryKey: queryKeys.social }),
      ]),
  });
  const managed = household.members.filter((member) => member.is_managed);
  const otherAccounts = accounts.filter((member) => member.id !== me.id);
  const invites = useMyInvites();
  const pending = (invites.data ?? []).filter(
    (invite) =>
      invite.type === 'household' &&
      invite.household_id === household.id &&
      invite.status === 'pending',
  );

  const invite = useMutation({
    mutationFn: () => createHouseholdInvite(household.id),
    onSuccess: (created) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.myInvites });
      router.push(inviteShareParams(created));
    },
    onError: (error) => Alert.alert(strings.invite.createError, errorMessage(error)),
  });

  const revoke = useMutation({
    mutationFn: (inviteId: string) => revokeInvite(inviteId),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.myInvites }),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const refreshContext = () => queryClient.invalidateQueries({ queryKey: queryKeys.context });

  // Members join and invitations are used on other phones: refetch whenever the screen shows.
  const refetchInvites = invites.refetch;
  useFocusEffect(
    useCallback(() => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.context });
      void refetchInvites();
    }, [refetchInvites]),
  );
  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshContext(), refetchInvites()]);
    } finally {
      setRefreshing(false);
    }
  };

  const remove = useMutation({
    mutationFn: (memberId: string) => removeHouseholdMember(memberId),
    onSuccess: refreshContext,
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const transfer = useMutation({
    mutationFn: (memberId: string) => transferOwnership(household.id, memberId),
    onSuccess: refreshContext,
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const removeProfile = useMutation({
    mutationFn: (memberId: string) => deleteManagedProfile(memberId),
    onSuccess: refreshContext,
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const leave = useMutation({
    mutationFn: () => leaveHousehold(household.id),
    onSuccess: async () => {
      const name = household.name;
      router.back();
      await afterLibrariesChanged();
      Alert.alert(strings.members.left(name));
    },
    onError: (error) => {
      // Someone else got an account here meanwhile: hand the library over first.
      if (rpcErrorMessage(error) === 'owner_must_transfer') {
        void refreshContext();
        router.push('/transfer-ownership');
      } else Alert.alert(errorMessage(error));
    },
  });

  const destroy = useMutation({
    mutationFn: () => deleteHousehold(household.id),
    onSuccess: async () => {
      const name = household.name;
      router.back();
      await afterLibrariesChanged();
      Alert.alert(strings.members.deleted(name));
    },
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  function accountActions(member: HouseholdMember) {
    Alert.alert(strings.members.actionsFor(member.display_name), undefined, [
      {
        text: strings.members.makeOwner,
        onPress: () => transfer.mutate(member.id),
      },
      {
        text: strings.members.remove,
        style: 'destructive',
        onPress: () =>
          Alert.alert(
            strings.members.removeTitle(member.display_name),
            strings.members.removeMessage,
            [
              { text: strings.common.cancel, style: 'cancel' },
              {
                text: strings.members.remove,
                style: 'destructive',
                onPress: () => remove.mutate(member.id),
              },
            ],
          ),
      },
      { text: strings.common.cancel, style: 'cancel' },
    ]);
  }

  function profileActions(member: HouseholdMember) {
    Alert.alert(strings.members.actionsFor(member.display_name), undefined, [
      {
        text: strings.members.rename,
        onPress: () => editName('member', member.id, member.display_name),
      },
      {
        text: strings.common.delete,
        style: 'destructive',
        onPress: () =>
          Alert.alert(
            strings.settings.deleteProfileTitle(member.display_name),
            strings.settings.deleteProfileMessage,
            [
              { text: strings.common.cancel, style: 'cancel' },
              {
                text: strings.common.delete,
                style: 'destructive',
                onPress: () => removeProfile.mutate(member.id),
              },
            ],
          ),
      },
      { text: strings.common.cancel, style: 'cancel' },
    ]);
  }

  function confirmRevoke(item: MyInvite) {
    Alert.alert(strings.members.revokeTitle, strings.members.revokeMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.members.revoke, style: 'destructive', onPress: () => revoke.mutate(item.id) },
    ]);
  }

  function confirmLeave() {
    if (isOwner && otherAccounts.length > 0) {
      router.push('/transfer-ownership');
      return;
    }
    const last = otherAccounts.length === 0;
    Alert.alert(
      strings.members.leaveTitle(household.name),
      last ? strings.members.leaveLast : strings.members.leaveMessage,
      [
        { text: strings.common.cancel, style: 'cancel' },
        { text: strings.members.leave, style: 'destructive', onPress: () => leave.mutate() },
      ],
    );
  }

  function confirmDelete() {
    Alert.alert(strings.members.deleteTitle(household.name), strings.members.deleteMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.common.continue,
        style: 'destructive',
        // A second, typed confirmation: the name of the library.
        onPress: () =>
          Alert.prompt(
            strings.members.deleteConfirm,
            strings.members.deleteConfirmLabel(household.name),
            [
              { text: strings.common.cancel, style: 'cancel' },
              {
                text: strings.members.deleteConfirm,
                style: 'destructive',
                onPress: (typed?: string) => {
                  if ((typed ?? '').trim() === household.name.trim()) destroy.mutate();
                  else Alert.alert(strings.members.deleteMismatch);
                },
              },
            ],
            'plain-text',
          ),
      },
    ]);
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />}
    >
      <Stack.Screen options={{ headerShown: true, title: strings.members.title }} />
      <View style={styles.head}>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>
          {strings.members.kicker}
        </Text>
        <Text style={[typography.heading, { color: colors.text }]} accessibilityRole="header">
          {household.name}
        </Text>
      </View>

      <SettingsSection title={strings.members.membersSection} hint={strings.members.membersHint}>
        {accounts.map((member) => {
          const isMe = member.id === me.id;
          const role = member.role === 'owner' ? strings.members.owner : strings.members.member;
          return (
            <SettingsRow
              key={member.id}
              avatar={member.display_name}
              label={
                isMe ? `${profile.display_name} (${strings.members.you})` : member.display_name
              }
              value={role}
              onPress={
                isMe
                  ? () => editName('account', member.id, profile.display_name)
                  : isOwner
                    ? () => accountActions(member)
                    : undefined
              }
              actionLabel={
                isMe ? strings.members.rename : strings.members.actionsFor(member.display_name)
              }
            />
          );
        })}
        <Button
          label={strings.members.invite}
          icon="person.badge.plus"
          loading={invite.isPending}
          onPress={() => invite.mutate()}
        />
        <Text style={[typography.meta, { color: colors.textMuted }]}>
          {strings.members.inviteHint}
        </Text>
      </SettingsSection>

      {pending.length > 0 ? (
        <SettingsSection title={strings.members.pendingSection}>
          {pending.map((item) => (
            <View key={item.id} style={styles.inviteRow}>
              <View style={styles.inviteText}>
                <Text
                  style={[typography.body, styles.code, { color: colors.text }]}
                  numberOfLines={1}
                >
                  {formatInviteCode(item.code)}
                </Text>
                <Text style={[typography.meta, { color: colors.textFaint }]}>
                  {strings.members.expiresOn(formatDate(item.expires_at))}
                </Text>
              </View>
              <Button
                label={strings.members.share}
                variant="plain"
                onPress={() => router.push(inviteShareParams(item))}
              />
              <Button
                label={strings.members.revoke}
                variant="danger"
                loading={revoke.isPending && revoke.variables === item.id}
                onPress={() => confirmRevoke(item)}
              />
            </View>
          ))}
        </SettingsSection>
      ) : null}

      <SettingsSection title={strings.members.managedSection} hint={strings.members.managedHint}>
        {managed.map((member) => (
          <SettingsRow
            key={member.id}
            avatar={member.display_name}
            label={member.display_name}
            value={strings.members.managed}
            onPress={() => profileActions(member)}
            actionLabel={strings.members.actionsFor(member.display_name)}
          />
        ))}
        <Button
          label={strings.settings.addProfile}
          icon="person.badge.plus"
          variant="secondary"
          onPress={() => editName('new-member')}
        />
      </SettingsSection>

      {isOwner ? (
        <SettingsSection title={strings.friends.title}>
          <SettingsSwitch
            label={strings.visibility.libraryFriends}
            hint={strings.visibility.libraryFriendsHint}
            value={
              (friendsVisibility.isPending
                ? friendsVisibility.variables
                : (household.friends_visibility ?? 'friends')) === 'friends'
            }
            onValueChange={(on) => friendsVisibility.mutate(on ? 'friends' : 'private')}
          />
        </SettingsSection>
      ) : null}

      <SettingsSection title={strings.readings.title}>
        <SettingsRow
          label={strings.members.readings}
          value={strings.settings.readingsHint}
          onPress={() => router.push('/readings')}
        />
      </SettingsSection>

      <View style={styles.danger}>
        <Button
          label={strings.members.leave}
          variant="danger"
          icon="rectangle.portrait.and.arrow.right"
          loading={leave.isPending}
          onPress={confirmLeave}
        />
        {isOwner ? (
          <Button
            label={strings.members.deleteLibrary}
            variant="danger"
            icon="trash"
            loading={destroy.isPending}
            onPress={confirmDelete}
          />
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  head: {
    gap: 2,
  },
  inviteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  inviteText: {
    flex: 1,
    gap: 2,
  },
  code: {
    letterSpacing: 1,
    fontVariant: ['tabular-nums'],
  },
  danger: {
    gap: spacing.xs,
    alignItems: 'flex-start',
  },
});
