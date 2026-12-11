import {
  LIBRARY_VISIBILITIES,
  type HouseholdMember,
  type LibraryVisibility,
} from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { ChoiceList } from '@/components/choice-list';
import { Icon } from '@/components/icon';
import { errorMessage } from '@/lib/error-message';
import { deleteManagedProfile, updateMyProfile } from '@/lib/household';
import { queryClient, queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { useSession } from '@/providers/session';
import { strings } from '@/strings';
import { hairline, MIN_TOUCH, spacing, typography, useColors } from '@/theme';

function editName(
  kind: 'household' | 'member' | 'new-member' | 'account',
  id?: string,
  name?: string,
) {
  router.push({ pathname: '/edit-name', params: { kind, id, name } });
}

export default function SettingsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { session, signOut } = useSession();
  const { profile, household, me, isOwner } = useHousehold();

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

  const removeProfile = useMutation({
    mutationFn: (memberId: string) => deleteManagedProfile(memberId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.context }),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  function memberActions(member: HouseholdMember) {
    Alert.alert(strings.settings.actionsFor(member.display_name), undefined, [
      {
        text: strings.settings.rename,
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

      <Section title={strings.settings.household}>
        <Row
          label={strings.settings.householdName}
          value={household.name}
          onPress={isOwner ? () => editName('household', household.id, household.name) : undefined}
          actionLabel={strings.settings.rename}
        />
      </Section>

      <Section title={strings.settings.members} hint={strings.settings.membersHint}>
        {household.members.map((member) => {
          const isMe = member.id === me.id;
          const detail = isMe
            ? strings.settings.you
            : member.is_managed
              ? strings.settings.managed
              : member.role === 'owner'
                ? strings.settings.owner
                : undefined;
          return (
            <Row
              key={member.id}
              avatar={member.display_name}
              label={member.display_name}
              value={detail}
              onPress={
                isMe
                  ? () => editName('account', member.id, profile.display_name)
                  : member.is_managed
                    ? () => memberActions(member)
                    : undefined
              }
              actionLabel={
                isMe ? strings.settings.rename : strings.settings.actionsFor(member.display_name)
              }
            />
          );
        })}
        <Button
          label={strings.settings.addProfile}
          icon="person.badge.plus"
          variant="secondary"
          onPress={() => editName('new-member')}
        />
      </Section>

      <Section title={strings.settings.visibility} hint={strings.settings.visibilityHint}>
        <ChoiceList
          choices={LIBRARY_VISIBILITIES.map((value) => ({
            value,
            label: strings.settings.visibilityOptions[value],
            description: strings.settings.visibilityDescriptions[value],
          }))}
          selected={profile.library_visibility}
          onSelect={(value) => visibility.mutate(value)}
        />
      </Section>

      <Section title={strings.settings.account}>
        <Row label={strings.settings.email} value={session?.user.email ?? '—'} />
        <Button label={strings.settings.signOut} variant="danger" onPress={confirmSignOut} />
      </Section>
    </ScrollView>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.section, { borderTopColor: colors.rule }]}>
      <Text style={[typography.kicker, { color: colors.wood }]} accessibilityRole="header">
        {title}
      </Text>
      {hint ? <Text style={[typography.meta, { color: colors.inkMuted }]}>{hint}</Text> : null}
      {children}
    </View>
  );
}

function Row({
  label,
  value,
  avatar,
  onPress,
  actionLabel,
}: {
  label: string;
  value?: string;
  avatar?: string;
  onPress?: () => void;
  actionLabel?: string;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={value ? `${label}, ${value}` : label}
      accessibilityHint={onPress ? actionLabel : undefined}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
    >
      {avatar ? <Avatar name={avatar} size={36} /> : null}
      <View style={styles.rowText}>
        <Text style={[typography.body, { color: colors.ink }]}>{label}</Text>
        {value ? <Text style={[typography.meta, { color: colors.inkFaint }]}>{value}</Text> : null}
      </View>
      {onPress ? <Icon name="chevron.right" size={14} color={colors.inkFaint} /> : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
  },
  section: {
    gap: spacing.md,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
});
