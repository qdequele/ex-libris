import type { Friend, FriendRequest } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import type { ReactNode } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { StateMessage } from '@/components/state-message';
import { useFriends } from '@/hooks/use-phase3';
import { useFriendAction, useFriendRequests } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { inviteShareParams } from '@/lib/invite-route';
import { createFriendInvite } from '@/lib/invites';
import { formatDate, strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/**
 * "Amis": requests to answer or withdraw, my friends, and the ways to add one (by name, or by a
 * link). Opened from Profil and from the Mes prêts header; a notification about a friend request
 * lands here (the requests are on top).
 */
export default function FriendsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const friends = useFriends();
  const requests = useFriendRequests();
  const act = useFriendAction();

  const invite = useMutation({
    mutationFn: createFriendInvite,
    onSuccess: (created) => router.push(inviteShareParams(created)),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const header = (
    <Stack.Screen
      options={{
        title: strings.friends.title,
        headerRight: () => (
          <IconButton
            icon="person.badge.plus"
            accessibilityLabel={strings.friends.add}
            onPress={() => router.push('/friend-add')}
          />
        ),
      }}
    />
  );

  if (friends.isPending) {
    return (
      <>
        {header}
        <StateMessage message={strings.common.loading} loading />
      </>
    );
  }
  if (friends.isError) {
    return (
      <>
        {header}
        <StateMessage
          tone="error"
          message={strings.friends.loadError}
          hint={errorMessage(friends.error)}
          onRetry={() => void friends.refetch()}
        />
      </>
    );
  }

  const incoming = requests.data?.incoming ?? [];
  const outgoing = requests.data?.outgoing ?? [];
  const busy = (userId: string, kind: string) =>
    act.isPending && act.variables?.userId === userId && act.variables.kind === kind;

  return (
    <>
      {header}
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}
        refreshControl={
          <RefreshControl
            refreshing={friends.isRefetching || requests.isRefetching}
            onRefresh={() => {
              void friends.refetch();
              void requests.refetch();
            }}
            tintColor={colors.textFaint}
          />
        }
      >
        <View style={styles.actions}>
          <Button
            label={strings.friends.add}
            icon="magnifyingglass"
            onPress={() => router.push('/friend-add')}
            style={styles.flex}
          />
          <Button
            label={strings.friends.inviteByLink}
            icon="link"
            variant="secondary"
            loading={invite.isPending}
            onPress={() => invite.mutate()}
            style={styles.flex}
          />
        </View>

        {incoming.length > 0 || outgoing.length > 0 ? (
          <Section title={strings.friends.requests}>
            {incoming.map((request) => (
              <PersonLine key={request.user_id} person={request} detail={requestDate(request)}>
                <View style={styles.answer}>
                  <Button
                    label={strings.friends.accept}
                    loading={busy(request.user_id, 'accept')}
                    onPress={() => act.mutate({ kind: 'accept', userId: request.user_id })}
                  />
                  <Button
                    label={strings.friends.decline}
                    variant="secondary"
                    loading={busy(request.user_id, 'decline')}
                    onPress={() => act.mutate({ kind: 'decline', userId: request.user_id })}
                  />
                </View>
              </PersonLine>
            ))}
            {outgoing.map((request) => (
              <PersonLine
                key={request.user_id}
                person={request}
                detail={`${strings.people.sent} · ${requestDate(request)}`}
              >
                <Button
                  label={strings.friends.cancelRequest}
                  variant="plain"
                  loading={busy(request.user_id, 'cancel')}
                  onPress={() => act.mutate({ kind: 'cancel', userId: request.user_id })}
                />
              </PersonLine>
            ))}
          </Section>
        ) : null}

        <Section title={strings.friends.count(friends.data.length)}>
          {friends.data.length === 0 ? (
            <View style={styles.empty}>
              <Text style={[typography.body, { color: colors.textMuted }]}>
                {strings.friends.empty}
              </Text>
              <Text style={[typography.meta, { color: colors.textFaint }]}>
                {strings.friends.emptyHint}
              </Text>
            </View>
          ) : (
            friends.data.map((friend) => <FriendRow key={friend.user_id} friend={friend} />)
          )}
        </Section>
      </ScrollView>
    </>
  );
}

function requestDate(request: FriendRequest): string {
  return strings.friends.requestedOn(formatDate(request.created_at));
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.section, { borderTopColor: colors.line }]}>
      <Text style={[typography.kicker, { color: colors.textMuted }]} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

function PersonLine({
  person,
  detail,
  children,
}: {
  person: { display_name: string; avatar_url?: string | null };
  detail: string;
  children?: ReactNode;
}) {
  const colors = useColors();
  return (
    <View style={styles.person}>
      <View style={styles.row} accessible accessibilityLabel={`${person.display_name}, ${detail}`}>
        <Avatar name={person.display_name} size={40} uri={person.avatar_url} />
        <View style={styles.text}>
          <Text style={[typography.body, { color: colors.text }]}>{person.display_name}</Text>
          <Text style={[typography.meta, { color: colors.textFaint }]}>{detail}</Text>
        </View>
      </View>
      {children}
    </View>
  );
}

function FriendRow({ friend }: { friend: Friend }) {
  const colors = useColors();
  const since = strings.friends.since(formatDate(friend.since));
  return (
    <Pressable
      onPress={() =>
        router.push({ pathname: '/friend/[userId]', params: { userId: friend.user_id } })
      }
      accessibilityRole="button"
      accessibilityLabel={`${friend.display_name}, ${since}`}
      style={({ pressed }) => [
        styles.row,
        styles.friend,
        { borderBottomColor: colors.line, opacity: pressed ? 0.6 : 1 },
      ]}
    >
      <Avatar name={friend.display_name} size={40} uri={friend.avatar_url} />
      <View style={styles.text}>
        <Text style={[typography.body, { color: colors.text }]}>{friend.display_name}</Text>
        <Text style={[typography.meta, { color: colors.textFaint }]}>{since}</Text>
      </View>
      <Icon name="chevron.right" size={14} color={colors.textFaint} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  flex: {
    flexGrow: 1,
  },
  section: {
    gap: spacing.md,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  person: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  friend: {
    paddingBottom: spacing.md,
    borderBottomWidth: hairline,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  answer: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingLeft: 40 + spacing.md,
  },
  empty: {
    gap: spacing.xs,
  },
});
