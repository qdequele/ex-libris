import type { Person } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useFriendAction, usePeopleSearch } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { appErrorKind } from '@/lib/errors';
import { inviteShareParams } from '@/lib/invite-route';
import { createFriendInvite } from '@/lib/invites';
import { queryClient, queryKeys } from '@/lib/query-client';
import { PEOPLE_QUERY, personAction, searchableQuery, type PersonAction } from '@/lib/social-state';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

const DEBOUNCE_MS = 400;

/** "Ajouter un ami": people found by name, one action each by relation, or a link to send. */
export default function FriendAddScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const query = searchableQuery(useDebouncedValue(text, DEBOUNCE_MS), PEOPLE_QUERY);
  const typed = searchableQuery(text, PEOPLE_QUERY);
  const people = usePeopleSearch(query);
  const act = useFriendAction();

  const invite = useMutation({
    mutationFn: createFriendInvite,
    onSuccess: (created) => router.push(inviteShareParams(created)),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  function run(person: Person, action: PersonAction) {
    if (action === 'open') {
      router.push({ pathname: '/friend/[userId]', params: { userId: person.user_id } });
      return;
    }
    const kind = action === 'add' ? 'send' : action;
    act.mutate(
      { kind, userId: person.user_id },
      // The result list shows the relation: refresh this search right away.
      {
        onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.people(query ?? '') }),
      },
    );
  }

  let body;
  if (typed === null) {
    body = <StateMessage message={strings.people.tooShort} hint={strings.people.hint} />;
  } else if (people.isError) {
    const throttled = appErrorKind(people.error) === 'too_soon';
    body = (
      <StateMessage
        tone={throttled ? 'neutral' : 'error'}
        message={throttled ? strings.people.throttled : errorMessage(people.error)}
        onRetry={throttled ? undefined : () => void people.refetch()}
      />
    );
  } else if (people.isPending || query !== typed) {
    body = <StateMessage message={strings.people.searching} loading />;
  } else if (people.data.length === 0) {
    body = (
      <StateMessage
        message={strings.people.noResult(query)}
        hint={strings.people.noResultHint}
        action={{ label: strings.friends.inviteByLink, onPress: () => invite.mutate() }}
      />
    );
  } else {
    body = (
      <FlatList
        data={people.data}
        keyExtractor={(person) => person.user_id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
        renderItem={({ item }) => {
          const action = personAction(item.relation);
          const busy = act.isPending && act.variables?.userId === item.user_id;
          return (
            <View style={[styles.row, { borderBottomColor: colors.line }]}>
              <Avatar name={item.display_name} size={40} uri={item.avatar_url} />
              <Text
                style={[typography.body, styles.name, { color: colors.text }]}
                numberOfLines={1}
              >
                {item.display_name}
              </Text>
              <Button
                label={strings.people.action[action]}
                variant={action === 'add' || action === 'accept' ? 'primary' : 'plain'}
                accessibilityHint={strings.people.actionHint[action]}
                loading={busy}
                onPress={() => run(item, action)}
              />
            </View>
          );
        }}
      />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Stack.Screen options={{ title: strings.people.title }} />
      <View style={styles.head}>
        <TextField
          label={strings.people.searchLabel}
          value={text}
          onChangeText={setText}
          placeholder={strings.people.searchPlaceholder}
          autoFocus
          autoCorrect={false}
          autoCapitalize="words"
          returnKeyType="search"
          maxLength={PEOPLE_QUERY.max}
          clearButtonMode="while-editing"
        />
        <Button
          label={strings.friends.inviteByLink}
          icon="link"
          variant="plain"
          loading={invite.isPending}
          onPress={() => invite.mutate()}
        />
      </View>
      <View style={styles.screen}>{body}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  head: {
    gap: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderBottomWidth: hairline,
  },
  name: {
    flex: 1,
  },
});
