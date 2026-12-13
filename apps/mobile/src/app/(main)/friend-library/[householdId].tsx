import type { FriendCopy } from '@exlibris/shared';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { memo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { AvailabilityBadge } from '@/components/who-has';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { useFriendWishlist } from '@/hooks/use-reading-lists';
import { useFriendCopies } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { friendBookParams } from '@/lib/friend-book-params';
import { COPIES_QUERY, searchableQuery } from '@/lib/social-state';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

const GRID_COLUMNS = 3;
const DEBOUNCE_MS = 350;

/**
 * "Bibliothèque d'un ami", read only: its books in title order, searched in Postgres
 * (`friend_library_copies`, friends' copies are not in my search token), page by page.
 */
export default function FriendLibraryScreen() {
  const { householdId, name } = useLocalSearchParams<{ householdId: string; name?: string }>();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const cellWidth = Math.floor(
    (width - spacing.xl * 2 - spacing.lg * (GRID_COLUMNS - 1)) / GRID_COLUMNS,
  );
  const [text, setText] = useState('');
  const query = searchableQuery(useDebouncedValue(text, DEBOUNCE_MS), COPIES_QUERY);
  const copies = useFriendCopies(householdId, query);
  const items = copies.data?.pages.flatMap((page) => page.items) ?? [];
  const total = copies.data?.pages[0]?.total ?? null;
  const libraryName = name ?? '';
  const wishlist = useFriendWishlist(householdId);
  const wishes = wishlist.data?.items.length ?? 0;

  const open = (copy: FriendCopy) =>
    router.push(friendBookParams(copy, { householdId, libraryName }));

  let empty;
  if (copies.isPending) empty = <StateMessage message={strings.common.loading} loading />;
  else if (copies.isError) {
    empty = (
      <StateMessage
        tone="error"
        message={strings.friendLibrary.loadError}
        hint={errorMessage(copies.error)}
        onRetry={() => void copies.refetch()}
      />
    );
  } else {
    empty = (
      <StateMessage
        message={query ? strings.friendLibrary.noResult(query) : strings.friendLibrary.empty}
      />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <Stack.Screen options={{ title: libraryName }} />
      <FlatList
        data={items}
        keyExtractor={(copy) => copy.copy_id}
        numColumns={GRID_COLUMNS}
        columnWrapperStyle={styles.gridRow}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}
        ListHeaderComponent={
          <View style={styles.head}>
            {wishes > 0 ? (
              <View style={styles.wishlist}>
                <Button
                  label={strings.wishlist.friendButton(wishes)}
                  icon="heart"
                  variant="secondary"
                  onPress={() =>
                    router.push({
                      pathname: '/friend-wishlist',
                      params: { householdId, name: libraryName },
                    })
                  }
                />
              </View>
            ) : null}
            <TextField
              label={strings.friendLibrary.searchLabel}
              value={text}
              onChangeText={setText}
              placeholder={strings.friendLibrary.searchPlaceholder}
              autoCorrect={false}
              returnKeyType="search"
              maxLength={COPIES_QUERY.max}
              clearButtonMode="while-editing"
            />
            {total !== null ? (
              <Text style={[typography.meta, { color: colors.textFaint }]}>
                {strings.friendLibrary.total(total)}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={empty}
        ListFooterComponent={
          copies.isFetchingNextPage ? (
            <ActivityIndicator
              color={colors.textFaint}
              style={styles.more}
              accessibilityLabel={strings.friendLibrary.loadingMore}
            />
          ) : undefined
        }
        onEndReachedThreshold={0.5}
        onEndReached={() => {
          if (copies.hasNextPage && !copies.isFetchingNextPage) void copies.fetchNextPage();
        }}
        renderItem={({ item }) => <Cell copy={item} width={cellWidth} onPress={open} />}
      />
    </View>
  );
}

const Cell = memo(function Cell({
  copy,
  width,
  onPress,
}: {
  copy: FriendCopy;
  width: number;
  onPress: (copy: FriendCopy) => void;
}) {
  const colors = useColors();
  const available = copy.availability === 'available';
  const label = [
    copy.title,
    copy.authors.join(', '),
    available ? strings.friendLibrary.available : strings.friendLibrary.lent,
  ]
    .filter(Boolean)
    .join(', ');
  return (
    <Pressable
      onPress={() => onPress(copy)}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={({ pressed }) => [styles.cell, { width, opacity: pressed ? 0.7 : 1 }]}
    >
      <BookCover uri={copy.cover_url} title={copy.title} authors={copy.authors} width={width} />
      <Text style={[typography.label, { color: colors.text }]} numberOfLines={2}>
        {copy.title}
      </Text>
      <AvailabilityBadge available={available} />
    </Pressable>
  );
});

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  content: {
    paddingHorizontal: spacing.xl,
    gap: spacing.lg,
  },
  head: {
    gap: spacing.xs,
    paddingTop: spacing.lg,
  },
  wishlist: {
    marginBottom: spacing.md,
  },
  gridRow: {
    gap: spacing.lg,
  },
  cell: {
    gap: spacing.xs,
  },
  more: {
    marginVertical: spacing.lg,
  },
});
