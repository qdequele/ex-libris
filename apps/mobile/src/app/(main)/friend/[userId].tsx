import {
  rpcErrorMessage,
  type FriendLibrary,
  type FriendProfile,
  type WorkBook,
} from '@exlibris/shared';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import type { ReactNode } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { StateMessage } from '@/components/state-message';
import { StarsLine } from '@/components/reviews-section';
import { useFriendAction, useFriendProfile } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { formatDate, strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/** "Fiche ami": name, counts, visible libraries, and recent reads and reviews when shared. */
export default function FriendScreen() {
  const { userId } = useLocalSearchParams<{ userId: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const profile = useFriendProfile(userId);
  const act = useFriendAction();

  const title = <Stack.Screen options={{ title: profile.data?.display_name ?? '' }} />;

  if (profile.isPending) {
    return (
      <>
        {title}
        <StateMessage message={strings.common.loading} loading />
      </>
    );
  }
  if (profile.isError) {
    const gone = rpcErrorMessage(profile.error) === 'not_a_friend';
    return (
      <>
        {title}
        <StateMessage
          tone={gone ? 'neutral' : 'error'}
          message={gone ? strings.friend.notFriend : strings.friend.loadError}
          hint={gone ? undefined : errorMessage(profile.error)}
          onRetry={gone ? undefined : () => void profile.refetch()}
        />
      </>
    );
  }

  const friend = profile.data;

  function confirmRemove() {
    Alert.alert(strings.friends.removeTitle(friend.display_name), strings.friends.removeMessage, [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.friends.remove,
        style: 'destructive',
        onPress: () =>
          act.mutate(
            { kind: 'remove', userId: friend.user_id },
            { onSuccess: () => router.back() },
          ),
      },
    ]);
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
      refreshControl={
        <RefreshControl
          refreshing={profile.isRefetching}
          onRefresh={() => void profile.refetch()}
          tintColor={colors.textFaint}
        />
      }
    >
      {title}
      <View style={styles.identity}>
        <Avatar name={friend.display_name} size={88} uri={friend.avatar_url} />
        <Text style={[typography.heading, { color: colors.text }]} accessibilityRole="header">
          {friend.display_name}
        </Text>
        {friend.shares_activity ? (
          <Text style={[typography.meta, { color: colors.textMuted }]}>
            {strings.friend.counts(friend.counts.read, friend.counts.reviews)}
          </Text>
        ) : null}
      </View>

      <Section title={strings.friend.libraries}>
        {friend.libraries.length === 0 ? (
          <Text style={[typography.body, { color: colors.textFaint }]}>
            {strings.friend.noLibrary}
          </Text>
        ) : (
          friend.libraries.map((library) => (
            <LibraryRow key={library.household_id} library={library} />
          ))
        )}
      </Section>

      {friend.shares_activity ? (
        <Activity friend={friend} />
      ) : (
        <Text style={[typography.message, { color: colors.textMuted }]}>
          {strings.friend.private(friend.display_name)}
        </Text>
      )}

      <Button
        label={strings.friends.remove}
        variant="danger"
        icon="person.badge.minus"
        loading={act.isPending}
        onPress={confirmRemove}
      />
    </ScrollView>
  );
}

function Activity({ friend }: { friend: FriendProfile }) {
  const colors = useColors();
  return (
    <>
      <Section title={strings.friend.reads}>
        {friend.recent_reads.length === 0 ? (
          <Text style={[typography.body, { color: colors.textFaint }]}>
            {strings.friend.noRead}
          </Text>
        ) : (
          friend.recent_reads.map((read) => (
            <BookLine
              key={read.work_key}
              book={read.book}
              detail={strings.friend.readOn(formatDate(read.read_at))}
            />
          ))
        )}
      </Section>
      <Section title={strings.friend.reviews}>
        {friend.reviews.length === 0 ? (
          <Text style={[typography.body, { color: colors.textFaint }]}>
            {strings.friend.noReview}
          </Text>
        ) : (
          friend.reviews.map((review) => (
            <BookLine
              key={review.work_key}
              book={review.book}
              detail={formatDate(review.updated_at)}
            >
              {review.rating ? <StarsLine rating={review.rating} /> : null}
              {review.comment ? (
                <Text style={[typography.body, { color: colors.text }]}>{review.comment}</Text>
              ) : null}
            </BookLine>
          ))
        )}
      </Section>
    </>
  );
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

function LibraryRow({ library }: { library: FriendLibrary }) {
  const colors = useColors();
  const line = [
    strings.friend.libraryLine(library.copies_count, library.available_count),
    library.wishlist_count > 0 ? strings.wishlist.count(library.wishlist_count) : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Pressable
      onPress={() =>
        router.push({
          pathname: '/friend-library/[householdId]',
          params: { householdId: library.household_id, name: library.name },
        })
      }
      accessibilityRole="button"
      accessibilityLabel={`${library.name}, ${line}`}
      style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
    >
      <Icon name="books.vertical" size={22} color={colors.accent} />
      <View style={styles.text}>
        <Text style={[typography.body, { color: colors.text }]}>{library.name}</Text>
        <Text style={[typography.meta, { color: colors.textFaint }]}>{line}</Text>
      </View>
      <Icon name="chevron.right" size={14} color={colors.textFaint} />
    </Pressable>
  );
}

function BookLine({
  book,
  detail,
  children,
}: {
  book: WorkBook | null;
  detail: string;
  children?: ReactNode;
}) {
  const colors = useColors();
  const title = book?.title ?? strings.friend.unknownBook;
  return (
    <View style={[styles.book, { borderBottomColor: colors.line }]}>
      <BookCover uri={book?.cover_url ?? null} title={title} authors={book?.authors} width={40} />
      <View style={styles.text}>
        <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
          {title}
        </Text>
        {book && book.authors.length > 0 ? (
          <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
            {book.authors.join(', ')}
          </Text>
        ) : null}
        <Text style={[typography.meta, { color: colors.textFaint }]}>{detail}</Text>
        {children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  identity: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  section: {
    gap: spacing.md,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 44,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  book: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingBottom: spacing.md,
    borderBottomWidth: hairline,
  },
});
