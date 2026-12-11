import type { BookHit } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';

import { BookRow } from '@/components/book-row';
import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { StateMessage } from '@/components/state-message';
import { TextField } from '@/components/text-field';
import { useBookSearch } from '@/hooks/use-book-search';
import { searchErrorKind } from '@/lib/catalogue';
import { errorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import { addManualScanItem } from '@/lib/scan-api';
import { scanReviewStore } from '@/lib/scan-decisions-store';
import { workFromHit } from '@/lib/scan-review';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/**
 * "Ajouter un livre oublié": a book the photos missed, found in the catalogue or typed by hand.
 * It becomes a manual item of the session, committed with the others.
 */
export default function ScanAddSheet() {
  const colors = useColors();
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  const [input, setInput] = useState('');
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const search = useBookSearch(input);

  const add = useMutation({
    mutationFn: async (book: { hit: BookHit } | { title: string; author: string | null }) => {
      if ('hit' in book) {
        const item = await addManualScanItem(
          sessionId,
          book.hit.title,
          book.hit.authors.join(', ') || null,
        );
        scanReviewStore.decide(sessionId, item.id, {
          action: 'chose_candidate',
          work: workFromHit(book.hit),
        });
        return item;
      }
      return addManualScanItem(sessionId, book.title, book.author);
    },
    onSuccess: () => {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      void queryClient.invalidateQueries({ queryKey: queryKeys.scanSession(sessionId) });
      router.back();
    },
  });

  return (
    <Sheet title={strings.scanItem.forgottenTitle} hint={strings.scanItem.forgottenIntro} scroll>
      <View style={styles.block}>
        <TextField
          label={strings.scanItem.searchLabel}
          placeholder={strings.scanItem.searchPlaceholder}
          value={input}
          onChangeText={setInput}
          autoCorrect={false}
          returnKeyType="search"
        />
        {input.trim() === '' ? null : search.isError ? (
          <StateMessage
            tone="error"
            message={strings.searchErrors[searchErrorKind(search.error)]}
            onRetry={() => void search.refetch()}
          />
        ) : search.isFetching && !search.data ? (
          <ActivityIndicator color={colors.textFaint} />
        ) : search.data && search.data.length === 0 ? (
          <Text style={[typography.body, { color: colors.textMuted }]}>
            {strings.add.noResult(search.query)}
          </Text>
        ) : (
          (search.data ?? [])
            .slice(0, 8)
            .map((hit) => (
              <BookRow
                key={hit.id}
                book={hit}
                onPress={(book) => (add.isPending ? undefined : add.mutate({ hit: book }))}
              />
            ))
        )}
      </View>

      <View style={styles.block}>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>
          {strings.scanItem.customSection}
        </Text>
        <TextField
          label={strings.scanItem.customTitle}
          value={title}
          onChangeText={setTitle}
          autoCapitalize="sentences"
        />
        <TextField
          label={strings.scanItem.customAuthors}
          value={author}
          onChangeText={setAuthor}
          autoCapitalize="words"
        />
        {add.isError ? (
          <Text style={[typography.meta, { color: colors.danger }]} accessibilityRole="alert">
            {errorMessage(add.error)}
          </Text>
        ) : null}
        <Button
          label={add.isPending ? strings.scanItem.forgottenAdding : strings.scanItem.forgottenSave}
          loading={add.isPending}
          disabled={title.trim() === '' || add.isPending}
          onPress={() => add.mutate({ title: title.trim(), author: author.trim() || null })}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  block: {
    gap: spacing.sm,
    marginBottom: spacing.xl,
  },
});
