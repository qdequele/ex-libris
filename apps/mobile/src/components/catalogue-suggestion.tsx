import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { afterLibraryWrite } from '@/hooks/use-library-writes';
import {
  acceptCatalogueSuggestion,
  dismissCatalogueSuggestion,
  fetchCatalogueSuggestion,
} from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import { strings } from '@/strings';
import { radius, shadows, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Button } from './button';

/**
 * Card on a custom book's page when the daily catalogue check found it by title and author:
 * a member links it (reads, reviews and the cover photo are kept) or says it is another book.
 * Books found by ISBN are linked by the check itself.
 */
export function CatalogueSuggestionCard({
  copyId,
  householdId,
}: {
  copyId: string;
  householdId: string;
}) {
  const colors = useColors();
  const key = queryKeys.catalogueSuggestion(copyId);
  const suggestion = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => fetchCatalogueSuggestion(copyId, signal),
  });

  const done = async () => {
    queryClient.setQueryData(key, null);
    await queryClient.invalidateQueries({ queryKey: queryKeys.copy(copyId) });
    void afterLibraryWrite(householdId);
  };
  const accept = useMutation({
    mutationFn: () => acceptCatalogueSuggestion(copyId),
    onSuccess: done,
    onError: (error) => Alert.alert(errorMessage(error)),
  });
  const dismiss = useMutation({
    mutationFn: () => dismissCatalogueSuggestion(copyId),
    onSuccess: () => queryClient.setQueryData(key, null),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const data = suggestion.data;
  if (!data) return null;
  const busy = accept.isPending || dismiss.isPending;
  return (
    <View style={[styles.card, shadows.card, { backgroundColor: colors.surface }]}>
      <Text style={[typography.kicker, { color: colors.textMuted }]}>
        {strings.catalogueSuggestion.kicker}
      </Text>
      <Text style={[typography.title, { color: colors.text }]} accessibilityRole="header">
        {strings.catalogueSuggestion.title}
      </Text>
      <View style={styles.book}>
        <BookCover uri={data.cover_url} title={data.title} authors={data.authors} width={52} />
        <View style={styles.bookText}>
          <Text style={[typography.body, { color: colors.text }]} numberOfLines={2}>
            {data.title}
          </Text>
          <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
            {data.authors.length > 0
              ? data.authors.join(', ')
              : strings.catalogueSuggestion.unknownAuthor}
          </Text>
        </View>
      </View>
      <Text style={[typography.meta, { color: colors.textMuted }]}>
        {strings.catalogueSuggestion.hint}
      </Text>
      <Button
        label={strings.catalogueSuggestion.accept}
        onPress={() => accept.mutate()}
        loading={accept.isPending}
        disabled={busy}
      />
      <Button
        label={strings.catalogueSuggestion.dismiss}
        variant="plain"
        onPress={() => dismiss.mutate()}
        loading={dismiss.isPending}
        disabled={busy}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.md,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  book: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginVertical: spacing.xs,
  },
  bookText: {
    flex: 1,
    gap: 2,
  },
});
