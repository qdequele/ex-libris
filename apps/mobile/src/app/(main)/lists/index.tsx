import { router, Stack } from 'expo-router';
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { ListCard } from '@/components/reading-list';
import { StateMessage } from '@/components/state-message';
import { useReadingLists } from '@/hooks/use-reading-lists';
import { errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

const COLUMNS = 2;

/** The reading lists of the active library (issue #9). */
export default function ListsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const lists = useReadingLists();
  const cardWidth = Math.floor((width - spacing.xl * 2 - spacing.md * (COLUMNS - 1)) / COLUMNS);

  const openList = (listId: string) =>
    router.push({ pathname: '/lists/[listId]', params: { listId } });
  const create = () => router.push('/list-edit');
  const hasWishlist = (lists.data ?? []).some((list) => list.kind === 'wishlist');

  return (
    <>
      <Stack.Screen options={{ title: strings.lists.title }} />
      <FlatList
        style={{ backgroundColor: colors.bg }}
        data={lists.data ?? []}
        keyExtractor={(list) => list.id}
        numColumns={COLUMNS}
        columnWrapperStyle={styles.columns}
        contentInsetAdjustmentBehavior="automatic"
        renderItem={({ item }) => <ListCard list={item} onOpen={openList} width={cardWidth} />}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[typography.body, { color: colors.textMuted }]}>{strings.lists.hint}</Text>
            {lists.data && !hasWishlist ? (
              <Button
                label={strings.wishlist.longTitle}
                icon="heart"
                variant="secondary"
                onPress={() => router.push('/wishlist')}
              />
            ) : null}
            {(lists.data?.length ?? 0) > 0 ? (
              <Button
                label={strings.lists.create}
                icon="plus"
                variant="secondary"
                onPress={create}
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          lists.isPending ? (
            <StateMessage message={strings.common.loading} loading />
          ) : lists.isError ? (
            <StateMessage
              tone="error"
              message={strings.lists.loadError}
              hint={errorMessage(lists.error)}
              onRetry={() => void lists.refetch()}
            />
          ) : (
            <StateMessage
              message={strings.lists.empty}
              hint={strings.lists.emptyHint}
              action={{ label: strings.lists.create, onPress: create }}
            />
          )
        }
        refreshControl={
          <RefreshControl
            refreshing={lists.isRefetching}
            onRefresh={() => void lists.refetch()}
            tintColor={colors.textFaint}
          />
        }
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl }]}
      />
    </>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.md,
  },
  header: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    paddingBottom: spacing.md,
  },
  columns: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
  },
});
