import type { BookHit } from '@exlibris/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookRow } from '@/components/book-row';
import { COVER_WIDTH } from '@/components/book-cover';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { StateMessage } from '@/components/state-message';
import { useBookSearch } from '@/hooks/use-book-search';
import { bookFromHit, encodeConfirmBook } from '@/lib/add-params';
import { searchErrorKind } from '@/lib/catalogue';
import { fetchOwnedWorkIds } from '@/lib/library';
import { queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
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
    <View style={[styles.screen, { backgroundColor: colors.paper, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.rule }]}>
        <Text style={[typography.kicker, { color: colors.wood }]}>{strings.add.kicker}</Text>
        <Text style={[typography.heading, { color: colors.ink }]} accessibilityRole="header">
          {strings.add.title}
        </Text>
        <View style={[styles.field, { backgroundColor: colors.paperDeep }]}>
          <Icon name="magnifyingglass" size={16} color={colors.inkFaint} />
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder={strings.add.searchPlaceholder}
            placeholderTextColor={colors.inkFaint}
            selectionColor={colors.wood}
            accessibilityLabel={strings.add.searchLabel}
            style={[typography.body, styles.input, { color: colors.ink }]}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            clearButtonMode="while-editing"
            returnKeyType="search"
            enablesReturnKeyAutomatically
          />
          {hasInput && isFetching ? (
            <ActivityIndicator size="small" color={colors.inkFaint} />
          ) : null}
        </View>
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
          <View style={[styles.separator, { backgroundColor: colors.rule }]} />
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
