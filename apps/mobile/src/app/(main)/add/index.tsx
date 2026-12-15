import type { BookHit } from '@exlibris/shared';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookRow } from '@/components/book-row';
import { COVER_WIDTH } from '@/components/book-cover';
import { Bouquin } from '@/components/bouquin';
import { Button } from '@/components/button';
import { Icon, type IconName } from '@/components/icon';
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

/**
 * "Ajouter": the shelf scan first, then the barcode and the catalogue search, and manual entry as
 * a last resort. The photo search ("do I have it?") is on the library's search field.
 */
export default function AddScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household } = useHousehold();
  const [input, setInput] = useState('');
  // The catalogue search: off until "Chercher un titre" is chosen.
  const [searching, setSearching] = useState(false);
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

  const close = (
    <IconButton
      icon="xmark"
      accessibilityLabel={strings.common.close}
      onPress={() => router.back()}
    />
  );

  // First the ways to add, the shelf scan above the others; the catalogue search opens on demand.
  if (!searching) {
    return (
      <ScrollView
        style={{ backgroundColor: colors.bg }}
        contentContainerStyle={[styles.choices, { paddingBottom: insets.bottom + spacing.xxl }]}
      >
        <View style={styles.topRow}>
          <Text
            style={[typography.heading, styles.flex, { color: colors.text }]}
            accessibilityRole="header"
          >
            {strings.add.title}
          </Text>
          {close}
        </View>

        <Pressable
          onPress={() => router.push('/scan-capture')}
          accessibilityRole="button"
          accessibilityLabel={strings.scanEntry.scanShelf}
          accessibilityHint={strings.scanEntry.scanShelfHint}
          style={({ pressed }) => [
            styles.scan,
            { backgroundColor: colors.butter, opacity: pressed ? 0.8 : 1 },
          ]}
        >
          <Bouquin size={104} move="read" />
          <View style={styles.flex}>
            <Text style={[typography.heading, styles.scanTitle, { color: colors.text }]}>
              {strings.scanEntry.scanShelf}
            </Text>
            <Text style={[typography.body, { color: colors.text }]}>
              {strings.scanEntry.scanShelfHint}
            </Text>
          </View>
        </Pressable>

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

        <View style={styles.tiles}>
          <Tile
            icon="barcode.viewfinder"
            label={strings.add.scanIsbn}
            hint={strings.add.scanIsbnHint}
            onPress={() => router.push('/add/scan')}
          />
          <Tile
            icon="magnifyingglass"
            label={strings.add.searchTile}
            hint={strings.add.searchTileHint}
            onPress={() => setSearching(true)}
          />
        </View>

        <Button
          label={strings.add.manualLink}
          variant="plain"
          onPress={() => router.push('/add/manual')}
        />
      </ScrollView>
    );
  }

  return (
    // A modal sheet: it starts below the status bar, so no top inset.
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      <View style={[styles.header, { borderBottomColor: colors.line }]}>
        <View style={styles.topRow}>
          <IconButton
            icon="chevron.left"
            accessibilityLabel={strings.add.backToChoices}
            onPress={() => {
              setInput('');
              setSearching(false);
            }}
          />
          <Text
            style={[typography.title, styles.flex, { color: colors.text }]}
            accessibilityRole="header"
          >
            {strings.add.searchTile}
          </Text>
          {close}
        </View>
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
            autoFocus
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

function Tile({
  icon,
  label,
  hint,
  onPress,
}: {
  icon: IconName;
  label: string;
  hint: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      style={({ pressed }) => [
        styles.tile,
        { backgroundColor: colors.surface, borderColor: colors.line, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <Icon name={icon} size={24} color={colors.accent} />
      <Text style={[typography.title, { color: colors.text }]}>{label}</Text>
      <Text style={[typography.meta, { color: colors.textMuted }]}>{hint}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  choices: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  scan: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.lg,
    paddingLeft: spacing.sm,
    paddingRight: spacing.lg,
    borderRadius: radius.lg,
  },
  scanTitle: {
    fontSize: 20,
    lineHeight: 24,
    marginBottom: spacing.xs,
  },
  tiles: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  tile: {
    flex: 1,
    gap: spacing.xs,
    padding: spacing.lg,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  resume: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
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
    marginRight: -spacing.md,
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
    marginTop: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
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
