import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { Sheet } from '@/components/sheet';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { afterReadingListsChanged, useReadingLists } from '@/hooks/use-reading-lists';
import { errorMessage } from '@/lib/error-message';
import { decodeListBooks } from '@/lib/reading-list-params';
import {
  addToReadingList,
  createReadingList,
  removeFromReadingList,
  type ReadingList,
} from '@/lib/reading-lists';
import { cleanName } from '@/lib/validation';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, MIN_TOUCH, spacing, typography, useColors } from '@/theme';

/**
 * "Ajouter à une liste": one book (from its page) or several (an author's books). A list that
 * already holds every book is ticked; for one book, a tap on it takes the book out again.
 */
export default function ListAddSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<{ books?: string }>();
  const books = useMemo(() => decodeListBooks(params.books), [params.books]);
  const { household } = useHousehold();
  const lists = useReadingLists();
  const [newName, setNewName] = useState('');
  const name = cleanName(newName);

  const holdsAll = (list: ReadingList) =>
    books.every((book) => list.items.some((item) => item.workKey === book.workKey));

  const toggle = useMutation({
    mutationFn: async (list: ReadingList) => {
      const single = books[0];
      if (books.length === 1 && single && holdsAll(list)) {
        await removeFromReadingList(list.id, single.workKey);
      } else {
        await addToReadingList(list.id, books);
      }
    },
    onSettled: () => afterReadingListsChanged(household.id),
  });

  const create = useMutation({
    mutationFn: async (next: string) => {
      const listId = await createReadingList(household.id, next, null);
      await addToReadingList(listId, books);
    },
    onSuccess: async () => {
      setNewName('');
      await afterReadingListsChanged(household.id);
    },
  });

  if (books.length === 0) {
    return (
      <Sheet title={strings.lists.pickTitle}>
        <StateMessage message={strings.lists.notFound} />
      </Sheet>
    );
  }

  const error = toggle.error ?? create.error;

  return (
    <Sheet title={strings.lists.pickTitle} hint={strings.lists.pickHint(books.length)} scroll>
      {lists.isPending ? <ActivityIndicator color={colors.textFaint} /> : null}
      <View>
        {(lists.data ?? [])
          .filter((list) => list.kind === 'list')
          .map((list, index) => {
            const ticked = holdsAll(list);
            const busy = toggle.isPending && toggle.variables?.id === list.id;
            return (
              <Pressable
                key={list.id}
                onPress={() => toggle.mutate(list)}
                disabled={toggle.isPending || (ticked && books.length > 1)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: ticked, busy }}
                accessibilityLabel={`${list.name}, ${strings.lists.books(list.items.length)}`}
                style={({ pressed }) => [
                  styles.row,
                  {
                    borderTopColor: colors.line,
                    borderTopWidth: index === 0 ? 0 : hairline,
                    backgroundColor: pressed ? colors.inset : undefined,
                  },
                ]}
              >
                <View style={styles.rowText}>
                  <Text style={[typography.body, { color: colors.text }]}>{list.name}</Text>
                  <Text style={[typography.meta, { color: colors.textFaint }]}>
                    {ticked ? strings.lists.inList : strings.lists.books(list.items.length)}
                  </Text>
                </View>
                {busy ? (
                  <ActivityIndicator size="small" color={colors.textFaint} />
                ) : (
                  <Icon
                    name={ticked ? 'checkmark.circle.fill' : 'circle'}
                    size={22}
                    color={ticked ? colors.accent : colors.textFaint}
                  />
                )}
              </Pressable>
            );
          })}
      </View>
      <View style={styles.create}>
        <TextField
          label={strings.lists.create}
          value={newName}
          onChangeText={setNewName}
          placeholder={strings.lists.newListPlaceholder}
          maxLength={100}
          returnKeyType="done"
          onSubmitEditing={() => name && create.mutate(name)}
        />
        <Button
          label={strings.lists.createAndAdd}
          variant="secondary"
          icon="plus"
          disabled={!name}
          loading={create.isPending}
          onPress={() => name && create.mutate(name)}
        />
      </View>
      {error ? (
        <Text style={[typography.body, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(error)}
        </Text>
      ) : null}
      <Button label={strings.lists.done} onPress={() => router.back()} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: MIN_TOUCH,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  create: {
    gap: spacing.sm,
  },
});
