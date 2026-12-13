import { Stack, useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover } from '@/components/book-cover';
import { ListSortChips } from '@/components/reading-list';
import { StateMessage } from '@/components/state-message';
import { useFriendWishlist, useListSort } from '@/hooks/use-reading-lists';
import { errorMessage } from '@/lib/error-message';
import { sortListItems } from '@/lib/reading-list-state';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/** The wishlist of a friend's library, read only: books they would like to have. */
export default function FriendWishlistScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { householdId, name } = useLocalSearchParams<{ householdId: string; name?: string }>();
  const wishlist = useFriendWishlist(householdId);
  const libraryName = wishlist.data?.name ?? name ?? '';
  const [sort, setSort] = useListSort();
  const items = useMemo(
    () => sortListItems(wishlist.data?.items ?? [], sort),
    [wishlist.data, sort],
  );

  return (
    <>
      <Stack.Screen options={{ title: '' }} />
      <FlatList
        style={{ backgroundColor: colors.bg }}
        data={items}
        keyExtractor={(book) => book.workKey}
        contentInsetAdjustmentBehavior="automatic"
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[typography.display, { color: colors.text }]} accessibilityRole="header">
              {strings.wishlist.friendTitle(libraryName)}
            </Text>
            <Text style={[typography.body, { color: colors.textMuted }]}>
              {strings.wishlist.friendHint}
            </Text>
            {items.length > 1 ? <ListSortChips value={sort} onChange={setSort} /> : null}
          </View>
        }
        renderItem={({ item }) => {
          const authors =
            item.authors.length > 0 ? item.authors.join(', ') : strings.book.unknownAuthor;
          return (
            <View style={styles.row} accessible accessibilityLabel={`${item.title}, ${authors}`}>
              <BookCover uri={item.coverUrl} title={item.title} authors={item.authors} />
              <View style={styles.text}>
                <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
                  {item.title}
                </Text>
                <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={1}>
                  {authors}
                </Text>
              </View>
            </View>
          );
        }}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: colors.line }]} />
        )}
        ListEmptyComponent={
          wishlist.isPending ? (
            <StateMessage message={strings.common.loading} loading />
          ) : wishlist.isError ? (
            <StateMessage
              tone="error"
              message={strings.wishlist.loadError}
              hint={errorMessage(wishlist.error)}
              onRetry={() => void wishlist.refetch()}
            />
          ) : (
            <StateMessage message={strings.wishlist.friendEmpty} />
          )
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  text: {
    flex: 1,
    gap: 2,
  },
  separator: {
    height: hairline,
    marginLeft: spacing.xl,
  },
});
