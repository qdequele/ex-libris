import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { TextField } from '@/components/text-field';
import { afterReadingListsChanged } from '@/hooks/use-reading-lists';
import { errorMessage } from '@/lib/error-message';
import { createReadingList, updateReadingList } from '@/lib/reading-lists';
import { cleanName } from '@/lib/validation';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

const DESCRIPTION_MAX = 500;

/** Create a reading list, or rename one (`listId`). */
export default function ListEditSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<{ listId?: string; name?: string; description?: string }>();
  const { household } = useHousehold();
  const editing = !!params.listId;
  const [nameInput, setNameInput] = useState(params.name ?? '');
  const [descriptionInput, setDescriptionInput] = useState(params.description ?? '');
  const [submitted, setSubmitted] = useState(false);
  const name = cleanName(nameInput);
  const description = descriptionInput.trim() === '' ? null : descriptionInput.trim();

  const save = useMutation({
    mutationFn: async ({ next }: { next: string }) => {
      if (params.listId) {
        await updateReadingList(params.listId, next, description);
        return params.listId;
      }
      return createReadingList(household.id, next, description);
    },
    onSuccess: async (listId) => {
      await afterReadingListsChanged(household.id);
      router.back();
      // A new list opens, ready for its first books.
      if (!editing) router.push({ pathname: '/lists/[listId]', params: { listId } });
    },
  });

  function submit() {
    setSubmitted(true);
    if (name) save.mutate({ next: name });
  }

  return (
    <Sheet title={editing ? strings.lists.renameTitle : strings.lists.createTitle}>
      <TextField
        label={strings.lists.nameLabel}
        value={nameInput}
        onChangeText={setNameInput}
        placeholder={strings.lists.namePlaceholder}
        autoFocus
        maxLength={100}
        returnKeyType="next"
        error={submitted && !name ? strings.lists.nameRequired : null}
      />
      <TextField
        label={strings.lists.descriptionLabel}
        value={descriptionInput}
        onChangeText={setDescriptionInput}
        maxLength={DESCRIPTION_MAX}
        multiline
      />
      {save.isError ? (
        <Text style={[typography.body, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(save.error)}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button label={strings.common.cancel} variant="plain" onPress={() => router.back()} />
        <Button label={strings.common.save} loading={save.isPending} onPress={submit} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
});
