import type { BookHit } from '@exlibris/shared';
import { useState, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookRow } from '@/components/book-row';
import { COVER_WIDTH } from '@/components/book-cover';
import { SearchMessage } from '@/components/search-message';
import { useBookSearch } from '@/hooks/use-book-search';
import { searchErrorKind } from '@/lib/catalogue';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

const NO_BOOKS: BookHit[] = [];

export default function SearchScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [input, setInput] = useState('');
  const { data, error, isError, isFetching, isPlaceholderData, query, refetch } =
    useBookSearch(input);

  const hasInput = input.trim().length > 0;
  const books = hasInput && !isError && data ? data : NO_BOOKS;

  let emptyState: ReactElement;
  if (!hasInput) {
    emptyState = <SearchMessage message={strings.search.invitation} />;
  } else if (isError && !isFetching) {
    emptyState = (
      <SearchMessage
        tone="error"
        message={strings.errors[searchErrorKind(error)]}
        onRetry={() => void refetch()}
      />
    );
  } else if (data === undefined || isFetching || isPlaceholderData) {
    emptyState = <SearchMessage message={strings.search.loading} loading />;
  } else {
    emptyState = (
      <SearchMessage message={strings.search.noResult(query)} hint={strings.search.noResultHint} />
    );
  }

  return (
    <View style={[styles.screen, { backgroundColor: colors.paper, paddingTop: insets.top }]}>
      <View style={[styles.header, { borderBottomColor: colors.rule }]}>
        <Text style={[typography.kicker, { color: colors.wood }]}>{strings.search.kicker}</Text>
        <Text style={[typography.display, { color: colors.ink }]} accessibilityRole="header">
          {strings.search.title}
        </Text>
        <View style={[styles.field, { backgroundColor: colors.paperDeep }]}>
          <TextInput
            value={input}
            onChangeText={setInput}
            placeholder={strings.search.placeholder}
            placeholderTextColor={colors.inkFaint}
            selectionColor={colors.wood}
            accessibilityLabel={strings.search.inputLabel}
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
      </View>

      <FlatList
        data={books}
        keyExtractor={(book) => book.id}
        renderItem={({ item }) => <BookRow book={item} />}
        ItemSeparatorComponent={() => (
          <View style={[styles.separator, { backgroundColor: colors.rule }]} />
        )}
        ListEmptyComponent={emptyState}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xl }}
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
    paddingTop: spacing.xl,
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
  separator: {
    height: hairline,
    marginLeft: spacing.xl + COVER_WIDTH + spacing.lg,
  },
});
