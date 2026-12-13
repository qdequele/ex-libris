import { useMutation } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '@/components/button';
import { LIST_SEPARATOR_INSET } from '@/components/library-item';
import { ListBookRow, ListSortChips, listTitle } from '@/components/reading-list';
import { StateMessage } from '@/components/state-message';
import { useLibraryOverview } from '@/hooks/use-library';
import { useMemberReads } from '@/hooks/use-phase3';
import { afterReadingListsChanged, useListSort, useReadingList } from '@/hooks/use-reading-lists';
import { errorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import { listProgress, sortListItems, type ListBookState } from '@/lib/reading-list-state';
import { deleteReadingList, removeFromReadingList, type ReadingList } from '@/lib/reading-lists';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, hitSlop, spacing, typography, useColors } from '@/theme';

/** One reading list: its books A to Z or latest first, where they are and what the active profile read. */
export default function ReadingListScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { listId } = useLocalSearchParams<{ listId: string }>();
  const { household, activeMember } = useHousehold();
  const listKey = queryKeys.readingList(listId);
  const list = useReadingList(listId);
  const overview = useLibraryOverview();
  const reads = useMemberReads(activeMember.id);
  const [editing, setEditing] = useState(false);
  const [sort, setSort] = useListSort();

  const progress = useMemo(
    () =>
      listProgress(
        sortListItems(list.data?.items ?? [], sort),
        overview.data?.items ?? [],
        reads.data ?? [],
        activeMember.id,
        household.id,
      ),
    [list.data, overview.data, reads.data, activeMember.id, household.id, sort],
  );

  /** Applies a change to the cached list; returns a rollback. */
  function updateCachedList(update: (current: ReadingList) => ReadingList): () => void {
    const previous = queryClient.getQueryData<ReadingList | null>(listKey);
    if (previous) queryClient.setQueryData<ReadingList | null>(listKey, update(previous));
    return () => queryClient.setQueryData(listKey, previous);
  }

  const remove = useMutation({
    mutationFn: (workKey: string) => removeFromReadingList(listId, workKey),
    onMutate: (workKey) =>
      updateCachedList((current) => ({
        ...current,
        items: current.items.filter((item) => item.workKey !== workKey),
      })),
    onError: (error, _key, rollback) => {
      rollback?.();
      Alert.alert(errorMessage(error));
    },
    onSettled: () => void afterReadingListsChanged(household.id),
  });

  const destroy = useMutation({
    mutationFn: () => deleteReadingList(listId),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: listKey });
      void afterReadingListsChanged(household.id);
      router.back();
    },
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  if (list.isPending) return <StateMessage message={strings.common.loading} loading />;
  if (list.isError || list.data === null) {
    return (
      <StateMessage
        tone={list.isError ? 'error' : 'neutral'}
        message={list.isError ? strings.lists.loadError : strings.lists.notFound}
        hint={list.isError ? errorMessage(list.error) : undefined}
        onRetry={list.isError ? () => void list.refetch() : undefined}
      />
    );
  }

  const current = list.data;
  const wishlist = current.kind === 'wishlist';

  const openBook = (book: ListBookState) => {
    if (book.copy) {
      router.push({ pathname: '/library/[copyId]', params: { copyId: book.copy.copy_id } });
    }
  };
  const confirmRemove = (book: ListBookState) => remove.mutate(book.item.workKey);
  const confirmDelete = () =>
    Alert.alert(strings.lists.deleteTitle, strings.lists.deleteMessage(current.name), [
      { text: strings.common.cancel, style: 'cancel' },
      { text: strings.common.delete, style: 'destructive', onPress: () => destroy.mutate() },
    ]);

  return (
    <>
      <Stack.Screen
        options={{
          title: '',
          headerRight: () =>
            current.items.length > 0 || editing ? (
              <Pressable
                onPress={() => setEditing((value) => !value)}
                hitSlop={hitSlop}
                accessibilityRole="button"
              >
                <Text style={[typography.label, { color: colors.accent }]}>
                  {editing ? strings.lists.done : strings.lists.edit}
                </Text>
              </Pressable>
            ) : null,
        }}
      />
      <FlatList
        style={{ backgroundColor: colors.bg }}
        data={progress.books}
        keyExtractor={(book) => book.item.workKey}
        contentInsetAdjustmentBehavior="automatic"
        renderItem={({ item }) => (
          <ListBookRow book={item} editing={editing} onOpen={openBook} onRemove={confirmRemove} />
        )}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: colors.line }]} />
        )}
        ListHeaderComponent={
          <View style={styles.header}>
            <Text style={[typography.display, { color: colors.text }]} accessibilityRole="header">
              {listTitle(current)}
            </Text>
            {wishlist ? (
              <Text style={[typography.body, { color: colors.textMuted }]}>
                {household.friends_visibility === 'private'
                  ? strings.wishlist.hiddenHint
                  : strings.wishlist.hint}
              </Text>
            ) : null}
            {current.description ? (
              <Text style={[typography.body, { color: colors.textMuted }]}>
                {current.description}
              </Text>
            ) : null}
            {wishlist && progress.total > 0 ? (
              <Text style={[typography.subtitle, { color: colors.text }]}>
                {strings.wishlist.count(progress.total)}
              </Text>
            ) : null}
            {!wishlist && progress.total > 0 ? (
              <View style={styles.progress}>
                <Text style={[typography.subtitle, { color: colors.text }]}>
                  {strings.lists.progress(progress.read, progress.total)}
                </Text>
                <Text style={[typography.meta, { color: colors.textMuted }]}>
                  {strings.lists.owned(progress.owned, progress.total)}
                </Text>
              </View>
            ) : null}
            <Button
              label={strings.lists.addBooks}
              icon="plus"
              variant="secondary"
              onPress={() => router.push({ pathname: '/list-pick', params: { listId } })}
            />
            {progress.total > 1 ? <ListSortChips value={sort} onChange={setSort} /> : null}
          </View>
        }
        ListEmptyComponent={
          wishlist ? (
            <StateMessage message={strings.wishlist.empty} hint={strings.wishlist.emptyHint} />
          ) : (
            <StateMessage message={strings.lists.listEmpty} hint={strings.lists.listEmptyHint} />
          )
        }
        ListFooterComponent={
          !wishlist && (editing || current.items.length === 0) ? (
            <View style={styles.footer}>
              <Button
                label={strings.lists.rename}
                variant="secondary"
                icon="pencil"
                onPress={() =>
                  router.push({
                    pathname: '/list-edit',
                    params: {
                      listId,
                      name: current.name,
                      description: current.description ?? '',
                    },
                  })
                }
              />
              <Button
                label={strings.lists.delete}
                variant="danger"
                icon="trash"
                loading={destroy.isPending}
                onPress={confirmDelete}
              />
            </View>
          ) : undefined
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl * 2 }}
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
  progress: {
    gap: 2,
  },
  separator: {
    height: hairline,
    marginLeft: LIST_SEPARATOR_INSET + spacing.md - spacing.lg,
  },
  footer: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.xl,
  },
});
