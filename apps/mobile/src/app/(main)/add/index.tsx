import type { BookHit } from '@exlibris/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookRow } from '@/components/book-row';
import { COVER_WIDTH } from '@/components/book-cover';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { StateMessage } from '@/components/state-message';
import { useBookSearch } from '@/hooks/use-book-search';
import { useOpenScanSessions } from '@/hooks/use-scan';
import { bookFromHit, encodeConfirmBook } from '@/lib/add-params';
import { searchErrorKind } from '@/lib/catalogue';
import { fetchOwnedWorkIds } from '@/lib/library';
import { queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { formatDate, strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

const NO_BOOKS: BookHit[] = [];

/** "Ajouter": catalogue search, with the barcode scanner and manual entry one tap away. */
export default function AddScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household } = useHousehold();
  const [input, setInput] = useState('');
  const { data, error, isError, isFetching, isPlaceholderData, query, refetch } =
    useBookSearch(input);

  const hasInput = input.trim().length > 0;
  const books = hasInput && !isError && data ? data : NO_BOOKS;
  const ids = books.map((book) => book.id);

  // "Déjà dans ta bibliothèque": read from Postgres, so it works without the library index.
  const openScans = useOpenScanSessions(household.id);
  const resumable = openScans.data?.[0];

  const owned = useQuery({
    queryKey: [...queryKeys.owned(household.id), ids],
    queryFn: () => fetchOwnedWorkIds(household.id, ids),
    enabled: ids.length > 0,
    placeholderData: keepPreviousData,
  });

  function openBook(book: BookHit) {
    router.push({
      pathname: '/add-confirm',
      params: {
        book: encodeConfirmBook(bookFromHit(book)),
        via: 'search',
        owned: owned.data?.has(book.id) ? '1' : '0',
      },
    });
  }

  let emptyState: ReactElement;
  if (!hasInput) {
    emptyState = <StateMessage message={strings.add.invitation} />;
  } else if (isError && !isFetching) {
    const kind = searchErrorKind(error);
    emptyState = (
      <StateMessage
        tone="error"
        message={strings.searchErrors[kind]}
        onRetry={() => void refetch()}
        action={
          kind === 'unavailable' || kind === 'unreachable'
            ? { label: strings.add.manualEntry, onPress: () => router.push('/add/manual') }
            : undefined
        }
      />
    );
  } else if (data === undefined || isFetching || isPlaceholderData) {
    emptyState = <StateMessage message={strings.add.loading} loading />;
  } else {
    emptyState = (
      <StateMessage
        message={strings.add.noResult(query)}
        hint={strings.add.noResultHint}
        action={{ label: strings.add.manualEntry, onPress: () => router.push('/add/manual') }}
      />
    );
  }

  return (
    // A modal sheet: it starts below the status bar, so no top inset.
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: colors.line }]}>
        <View style={styles.topRow}>
          <Text style={[typography.kicker, styles.kicker, { color: colors.textMuted }]}>
            {strings.add.kicker}
          </Text>
          <IconButton
            icon="xmark"
            accessibilityLabel={strings.common.close}
            onPress={() => router.back()}
          />
        </View>
        <Text style={[typography.heading, { color: colors.text }]} accessibilityRole="header">
          {strings.add.title}
        </Text>
        <View style={[styles.field, { backgroundColor: colors.surface, borderColor: colors.line }]}>
          <Icon name="magnifyingglass" size={16} color={colors.textFaint} />
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder={strings.add.searchPlaceholder}
            placeholderTextColor={colors.textFaint}
            selectionColor={colors.accent}
            accessibilityLabel={strings.add.searchLabel}
            style={[typography.body, styles.input, { color: colors.text }]}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
            enablesReturnKeyAutomatically
          />
          {hasInput && isFetching ? (
            <ActivityIndicator size="small" color={colors.textFaint} />
          ) : null}
        </View>
        <View style={styles.actions}>
          <Button
            label={strings.scanEntry.scanShelf}
            icon="books.vertical"
            style={styles.action}
            onPress={() => router.push('/scan-capture')}
          />
          <Button
            label={strings.scanEntry.photoSearch}
            icon="camera.viewfinder"
            variant="secondary"
            style={styles.action}
            onPress={() => router.push('/photo-search')}
          />
        </View>
        {resumable ? (
          <Pressable
            onPress={() =>
              router.push({ pathname: '/scan-review', params: { sessionId: resumable.id } })
            }
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.resume,
              { backgroundColor: colors.accentWash, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Icon name="arrow.uturn.forward" size={16} color={colors.accent} />
            <View style={styles.resumeText}>
              <Text style={[typography.label, { color: colors.text }]}>
                {strings.scanEntry.resume}
              </Text>
              <Text style={[typography.meta, { color: colors.textMuted }]}>
                {strings.scanEntry.resumeDetail(
                  resumable.photoCount,
                  formatDate(resumable.created_at),
                )}
              </Text>
            </View>
            <Icon name="chevron.right" size={14} color={colors.textFaint} />
          </Pressable>
        ) : null}
        <View style={styles.actions}>
          <Button
            label={strings.add.scanIsbn}
            icon="barcode.viewfinder"
            variant="secondary"
            style={styles.action}
            onPress={() => router.push('/add/scan')}
          />
          <Button
            label={strings.add.manualEntry}
            icon="square.and.pencil"
            variant="secondary"
            style={styles.action}
            onPress={() => router.push('/add/manual')}
          />
        </View>
      </View>

      <FlatList
        data={books}
        keyExtractor={(book) => book.id}
        renderItem={({ item }) => (
          <BookRow book={item} owned={owned.data?.has(item.id) ?? false} onPress={openBook} />
        )}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: colors.line }]} />
        )}
        ListEmptyComponent={emptyState}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl * 2 }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  resume: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.md,
  },
  resumeText: {
    flex: 1,
    gap: 2,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: -spacing.sm,
  },
  kicker: {
    flex: 1,
  },
  header: {
    gap: spacing.xs,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.lg,
    borderBottomWidth: hairline,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  input: {
    flex: 1,
    paddingVertical: spacing.md,
  },
  actions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  action: {
    flexGrow: 1,
    paddingHorizontal: spacing.md,
  },
  separator: {
    height: hairline,
    marginLeft: spacing.xl + COVER_WIDTH + spacing.lg,
  },
});
