import type { LibraryDoc } from '@exlibris/shared';
import { router } from 'expo-router';
import { useMemo, useState, type ReactElement } from 'react';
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
import { useMemberReads, useNotifications } from '@/hooks/use-phase3';
import { usePreference } from '@/hooks/use-preference';
import { syncLibraryIndex } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { isBorrowedDoc, loanLineOf } from '@/lib/library-docs';
import { hasActiveFilters, READ_FILTERS } from '@/lib/library-filters';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { preferenceKeys } from '@/lib/preferences';
import { readStatusOf, statusByWork } from '@/lib/read-status';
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
  const notifications = useNotifications();
  const unread = (notifications.data ?? []).filter((item) => item.read_at === null).length;
  const [input, setInput] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = usePreference(preferenceKeys.libraryView, 'grid', VIEW_MODES);
  const { data, error, isError, isFetching, isPending, query, filters, refetch } =
    useLibrarySearch(input);

  const docs = data?.items ?? NO_DOCS;
  const borrowedScope = filters.scope === 'borrowed';
  // A borrowed copy's document carries its lender's reads: mine come from my own reads.
  const myReads = useMemberReads(activeMember.id, borrowedScope);
  const myStatuses = useMemo(
    () => statusByWork(myReads.data ?? [], activeMember.id),
    [myReads.data, activeMember.id],
  );
  const statusOf = (doc: LibraryDoc) =>
    isBorrowedDoc(doc, household.id)
      ? (myStatuses.get(doc.work_key) ?? null)
      : readStatusOf(doc, activeMember.id);
  const filtered = query !== '' || hasActiveFilters(filters);
  const loanLabels = { lentTo: strings.borrowed.lentTo, lentBy: strings.borrowed.lentBy };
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

  const openSwitcher = () => router.push('/libraries');

  const openCopy = (doc: LibraryDoc) =>
    router.push({
      pathname: '/library/[copyId]',
      // A copy lent to me belongs to another library: the sheet shows it read-only.
      params:
        isBorrowedDoc(doc, household.id) && doc.loan_id
          ? { copyId: doc.id, loanId: doc.loan_id }
          : { copyId: doc.id },
    });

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
  } else if (borrowedScope && !filtered) {
    emptyState = (
      <StateMessage
        message={strings.borrowed.empty}
        action={{ label: strings.loans.title, onPress: () => router.navigate('/loans') }}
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
      <View style={styles.topRow}>
        <Pressable
          style={styles.kicker}
          onPress={openSwitcher}
          // The title below is the accessible button; the kicker is a larger tap area only.
          accessible={false}
          importantForAccessibility="no"
        >
          <Text style={[typography.kicker, { color: colors.wood }]}>{strings.library.kicker}</Text>
        </Pressable>
        <IconButton
          icon="bell"
          badge={unread}
          accessibilityLabel={strings.notifications.bell(unread)}
          onPress={() => router.push('/notifications')}
        />
        <IconButton
          icon="chart.bar"
          accessibilityLabel={strings.readings.title}
          onPress={() => router.push('/readings')}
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
      <Pressable
        style={({ pressed }) => [styles.title, { opacity: pressed ? 0.6 : 1 }]}
        onPress={openSwitcher}
        accessibilityRole="button"
        accessibilityLabel={strings.libraries.switchLabel(household.name)}
      >
        {/* The chevron is inline, so it follows the last word whatever the line count. */}
        <Text style={[typography.heading, { color: colors.ink }]} numberOfLines={2}>
          {household.name}
          {'\u00a0'}
          <View style={styles.chevron}>
            <Icon name="chevron.down" size={14} color={colors.wood} />
          </View>
        </Text>
      </Pressable>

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

      <View style={styles.scopes} accessibilityRole="tablist">
        <Chip
          label={strings.borrowed.ownFilter}
          selected={!borrowedScope}
          onPress={() => libraryFiltersStore.update({ scope: 'mine' })}
        />
        <Chip
          label={strings.borrowed.filter}
          selected={borrowedScope}
          onPress={() => libraryFiltersStore.update({ scope: 'borrowed' })}
        />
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
        {borrowedScope ? null : (
          <>
            <View style={[styles.chipRule, { backgroundColor: colors.rule }]} />
            <Chip
              label={filters.location ?? strings.library.locationFilter}
              selected={filters.location !== null}
              disclosure
              onPress={() =>
                router.push({ pathname: '/library-filter', params: { kind: 'location' } })
              }
            />
            <Chip
              label={
                filters.status !== null
                  ? strings.copyStatus[filters.status]
                  : strings.library.statusFilter
              }
              selected={filters.status !== null}
              disclosure
              onPress={() =>
                router.push({ pathname: '/library-filter', params: { kind: 'status' } })
              }
            />
          </>
        )}
      </ScrollView>

      {data?.source === 'database' ? (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Icon name="exclamationmark.circle" size={14} color={colors.inkMuted} />
          <Text style={[typography.meta, styles.noticeText, { color: colors.inkMuted }]}>
            {strings.library.fallbackNotice}
          </Text>
        </View>
      ) : null}
      <View style={styles.countRow}>
        <Text style={[typography.meta, styles.count, { color: colors.inkFaint }]}>
          {docs.length > 0 ? strings.library.count(docs.length) : ''}
        </Text>
        <IconButton
          icon={view === 'grid' ? 'list.bullet' : 'square.grid.3x2'}
          accessibilityLabel={view === 'grid' ? strings.library.listView : strings.library.gridView}
          onPress={() => setView(view === 'grid' ? 'list' : 'grid')}
        />
      </View>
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
              readStatus={statusOf(item)}
              onPress={openCopy}
              loanLine={loanLineOf(item, household.id, loanLabels)}
              width={cellWidth}
            />
          ) : (
            <LibraryRow
              doc={item}
              readStatus={statusOf(item)}
              onPress={openCopy}
              loanLine={loanLineOf(item, household.id, loanLabels)}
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
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginBottom: -spacing.md,
  },
  kicker: {
    flex: 1,
    alignSelf: 'stretch',
    justifyContent: 'center',
  },
  title: {
    alignSelf: 'stretch',
  },
  chevron: {
    width: 16,
    height: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  countRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginVertical: -spacing.sm,
  },
  count: {
    flex: 1,
  },
  scopes: {
    flexDirection: 'row',
    gap: spacing.sm,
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
