import type { LibraryDoc } from '@exlibris/shared';
import { router } from 'expo-router';
import { useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { LIST_SEPARATOR_INSET, LibraryGridItem, LibraryRow } from '@/components/library-item';
import { StateMessage } from '@/components/state-message';
import { useLibrarySearch } from '@/hooks/use-library';
import { usePreference } from '@/hooks/use-preference';
import { syncLibraryIndex } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { hasActiveFilters, READ_FILTERS } from '@/lib/library-filters';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { preferenceKeys } from '@/lib/preferences';
import { readStatusOf } from '@/lib/read-status';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, hitSlop, radius, spacing, typography, useColors } from '@/theme';

const VIEW_MODES = ['grid', 'list'] as const;
const GRID_COLUMNS = 3;
const NO_DOCS: LibraryDoc[] = [];

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { household, activeMember, me } = useHousehold();
  const [input, setInput] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = usePreference(preferenceKeys.libraryView, 'grid', VIEW_MODES);
  const { data, error, isError, isFetching, isPending, query, filters, refetch } =
    useLibrarySearch(input);

  const docs = data?.items ?? NO_DOCS;
  const filtered = query !== '' || hasActiveFilters(filters);
  const cellWidth = Math.floor(
    (width - spacing.xl * 2 - spacing.lg * (GRID_COLUMNS - 1)) / GRID_COLUMNS,
  );

  async function refresh() {
    setRefreshing(true);
    // Push pending changes to the index first, so the refreshed list is complete.
    await syncLibraryIndex();
    await refetch();
    setRefreshing(false);
  }

  const openCopy = (doc: LibraryDoc) =>
    router.push({ pathname: '/library/[copyId]', params: { copyId: doc.id } });

  let emptyState: ReactElement;
  if (isPending) {
    emptyState = <StateMessage message={strings.common.loading} loading />;
  } else if (isError) {
    emptyState = (
      <StateMessage
        tone="error"
        message={strings.library.loadError}
        hint={errorMessage(error)}
        onRetry={() => void refetch()}
      />
    );
  } else if (!filtered) {
    emptyState = (
      <StateMessage
        message={strings.library.emptyTitle}
        hint={strings.scanEntry.emptyLibraryHint}
        action={{ label: strings.scanEntry.scanShelf, onPress: () => router.push('/scan-capture') }}
        secondaryAction={{
          label: strings.scanEntry.addOne,
          onPress: () => router.navigate('/add'),
        }}
      />
    );
  } else {
    emptyState = (
      <StateMessage
        message={strings.library.noResult}
        hint={strings.library.noResultHint}
        action={
          hasActiveFilters(filters)
            ? { label: strings.library.clearFilters, onPress: () => libraryFiltersStore.reset() }
            : undefined
        }
      />
    );
  }

  const header = (
    <View style={[styles.header, { borderBottomColor: colors.rule }]}>
      <View style={styles.titleRow}>
        <View style={styles.titleText}>
          <Text style={[typography.kicker, { color: colors.wood }]}>{strings.library.kicker}</Text>
          <Text
            style={[typography.heading, { color: colors.ink }]}
            accessibilityRole="header"
            numberOfLines={2}
          >
            {household.name}
          </Text>
        </View>
        <IconButton
          icon={view === 'grid' ? 'list.bullet' : 'square.grid.3x2'}
          accessibilityLabel={view === 'grid' ? strings.library.listView : strings.library.gridView}
          onPress={() => setView(view === 'grid' ? 'list' : 'grid')}
        />
        <Pressable
          onPress={() => router.push('/profiles')}
          hitSlop={hitSlop}
          accessibilityRole="button"
          accessibilityLabel={strings.library.profileButton(
            activeMember.id === me.id ? strings.profiles.you : activeMember.display_name,
          )}
          style={({ pressed }) => [styles.profile, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Avatar name={activeMember.display_name} size={36} />
        </Pressable>
      </View>

      <View style={[styles.field, { backgroundColor: colors.paperDeep }]}>
        <Icon name="magnifyingglass" size={16} color={colors.inkFaint} />
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder={strings.library.searchPlaceholder}
          placeholderTextColor={colors.inkFaint}
          selectionColor={colors.wood}
          accessibilityLabel={strings.library.searchLabel}
          style={[typography.body, styles.input, { color: colors.ink }]}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
        />
        {isFetching && !refreshing ? (
          <ActivityIndicator size="small" color={colors.inkFaint} />
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.chips}
        keyboardShouldPersistTaps="handled"
      >
        {READ_FILTERS.map((read) => (
          <Chip
            key={read}
            label={strings.library.readFilter[read]}
            selected={filters.read === read}
            onPress={() => libraryFiltersStore.update({ read })}
          />
        ))}
        <View style={[styles.chipRule, { backgroundColor: colors.rule }]} />
        <Chip
          label={filters.location ?? strings.library.locationFilter}
          selected={filters.location !== null}
          disclosure
          onPress={() => router.push({ pathname: '/library-filter', params: { kind: 'location' } })}
        />
        <Chip
          label={
            filters.status !== null
              ? strings.copyStatus[filters.status]
              : strings.library.statusFilter
          }
          selected={filters.status !== null}
          disclosure
          onPress={() => router.push({ pathname: '/library-filter', params: { kind: 'status' } })}
        />
      </ScrollView>

      {data?.source === 'database' ? (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Icon name="exclamationmark.circle" size={14} color={colors.inkMuted} />
          <Text style={[typography.meta, styles.noticeText, { color: colors.inkMuted }]}>
            {strings.library.fallbackNotice}
          </Text>
        </View>
      ) : null}
      {docs.length > 0 ? (
        <Text style={[typography.meta, { color: colors.inkFaint }]}>
          {strings.library.count(docs.length)}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.paper, paddingTop: insets.top }]}>
      {header}
      <FlatList
        key={view}
        data={docs}
        keyExtractor={(doc) => doc.id}
        numColumns={view === 'grid' ? GRID_COLUMNS : 1}
        columnWrapperStyle={view === 'grid' ? styles.gridRow : undefined}
        renderItem={({ item }) =>
          view === 'grid' ? (
            <LibraryGridItem
              doc={item}
              readStatus={readStatusOf(item, activeMember.id)}
              onPress={openCopy}
              width={cellWidth}
            />
          ) : (
            <LibraryRow
              doc={item}
              readStatus={readStatusOf(item, activeMember.id)}
              onPress={openCopy}
            />
          )
        }
        ItemSeparatorComponent={
          view === 'list'
            ? () => <View style={[styles.separator, { backgroundColor: colors.rule }]} />
            : undefined
        }
        ListEmptyComponent={emptyState}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            tintColor={colors.inkFaint}
          />
        }
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[
          view === 'grid' ? styles.gridContent : null,
          { paddingBottom: insets.bottom + spacing.xxl * 2 },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  header: {
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    paddingBottom: spacing.md,
    borderBottomWidth: hairline,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  titleText: {
    flex: 1,
    gap: 2,
  },
  profile: {
    marginLeft: spacing.xs,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  input: {
    flex: 1,
    paddingVertical: spacing.md,
  },
  chips: {
    gap: spacing.sm,
    alignItems: 'center',
  },
  chipRule: {
    width: hairline,
    height: 20,
    marginHorizontal: spacing.xs,
  },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.xs,
  },
  noticeText: {
    flex: 1,
  },
  gridContent: {
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
    gap: spacing.xl,
  },
  gridRow: {
    gap: spacing.lg,
  },
  separator: {
    height: hairline,
    marginLeft: LIST_SEPARATOR_INSET,
  },
});
