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
import { HomePill, HomeSectionTitle, PileShelf, RecentRow } from '@/components/library-home';
import { LIST_SEPARATOR_INSET, LibraryGridItem, LibraryRow } from '@/components/library-item';
import { StateMessage } from '@/components/state-message';
import { useLibraryOverview, useLibrarySearch } from '@/hooks/use-library';
import { useMyLoans, useNotifications } from '@/hooks/use-phase3';
import { useFriendRequests } from '@/hooks/use-social';
import { usePreference } from '@/hooks/use-preference';
import { syncLibraryIndex } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { isBorrowedDoc, loanLineOf, type LibraryItem } from '@/lib/library-docs';
import { hasActiveFilters, READ_FILTERS } from '@/lib/library-filters';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { libraryHome } from '@/lib/library-home';
import { roleOf, segmentLoans } from '@/lib/loan-state';
import { allLoans } from '@/lib/loans';
import { preferenceKeys } from '@/lib/preferences';
import { readStatusOf } from '@/lib/read-status';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { fonts, hairline, hitSlop, radius, spacing, typography, useColors } from '@/theme';

const VIEW_MODES = ['grid', 'list'] as const;
const GRID_COLUMNS = 3;
const NO_DOCS: LibraryItem[] = [];

export default function LibraryScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { household, activeMember, me } = useHousehold();
  // No notification list any more, but the subscription stays: a friend's action (a request, a
  // return) refreshes loans, the library and the avatar badge below.
  useNotifications();
  // Loans and friend requests waiting for my answer: a badge on the avatar (Profil).
  const loans = useMyLoans();
  const friendRequests = useFriendRequests();
  const segments = loans.data ? segmentLoans(allLoans(loans.data)) : null;
  const toAnswer = (segments?.toAnswer.length ?? 0) + (friendRequests.data?.incoming.length ?? 0);
  // Books lent to me that I still have: gifts are never given back.
  const toReturn =
    segments?.borrowed.filter(
      (loan) => roleOf(loan) === 'borrower' && loan.type === 'loan' && loan.status === 'active',
    ).length ?? 0;
  const overview = useLibraryOverview();
  const home = useMemo(
    () => libraryHome(overview.data?.items ?? NO_DOCS, activeMember.id),
    [overview.data, activeMember.id],
  );
  const [input, setInput] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = usePreference(preferenceKeys.libraryView, 'grid', VIEW_MODES);
  const { data, error, isError, isFetching, isPending, query, filters, refetch } =
    useLibrarySearch(input);

  // Filters stay folded away until asked for; a count on the button says some are on.
  const activeFilterCount =
    (filters.scope === 'borrowed' ? 1 : 0) +
    (filters.read !== 'all' ? 1 : 0) +
    (filters.location !== null ? 1 : 0) +
    (filters.status !== null ? 1 : 0);
  const [filtersOpen, setFiltersOpen] = useState(activeFilterCount > 0);

  const docs = data?.items ?? NO_DOCS;
  const borrowedScope = filters.scope === 'borrowed';
  const filtered = query !== '' || hasActiveFilters(filters);
  const loanLabels = { lentTo: strings.borrowed.lentTo, lentBy: strings.borrowed.lentBy };
  const contentWidth = width - spacing.xl * 2;
  const cellWidth = Math.floor((contentWidth - spacing.lg * (GRID_COLUMNS - 1)) / GRID_COLUMNS);
  // The home (counts and shelves) shows on the whole library only, not on a search.
  const showHome = !filtered && !borrowedScope && home.total > 0;
  const firstName = activeMember.display_name.trim().split(/\s+/)[0] ?? '';
  const openFiltered = (update: Parameters<typeof libraryFiltersStore.update>[0]) => {
    libraryFiltersStore.update(update);
    setFiltersOpen(true);
  };

  async function refresh() {
    setRefreshing(true);
    // Push pending changes to the index first, so the refreshed list is complete.
    await syncLibraryIndex();
    await refetch();
    setRefreshing(false);
  }

  const openSwitcher = () => router.push('/libraries');

  const openCopy = (doc: LibraryItem) =>
    router.push({
      pathname: '/library/[copyId]',
      // A copy lent to me belongs to another library: the sheet shows it read-only.
      params:
        isBorrowedDoc(doc, household.id) && doc.loan_id
          ? { copyId: doc.copy_id, loanId: doc.loan_id }
          : { copyId: doc.copy_id },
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
        action={{ label: strings.loans.kicker, onPress: () => router.push('/loans') }}
      />
    );
  } else if (!filtered) {
    emptyState = (
      <StateMessage
        mascot
        message={strings.library.emptyTitle}
        hint={strings.scanEntry.emptyLibraryHint}
        action={{ label: strings.scanEntry.scanShelf, onPress: () => router.push('/scan-capture') }}
        secondaryAction={{
          label: strings.scanEntry.addOne,
          onPress: () => router.push('/add'),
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
    <View style={styles.header}>
      <View style={styles.topRow}>
        <Pressable
          onPress={() => router.push('/settings')}
          hitSlop={hitSlop}
          accessibilityRole="button"
          accessibilityLabel={strings.library.profileButton(
            activeMember.id === me.id ? strings.profiles.you : activeMember.display_name,
            toAnswer,
          )}
          style={({ pressed }) => ({ opacity: pressed ? 0.7 : 1 })}
        >
          <Avatar name={activeMember.display_name} size={40} />
          {toAnswer > 0 ? (
            <View style={[styles.badge, { backgroundColor: colors.accent }]} accessible={false}>
              <Text style={[typography.label, styles.badgeText, { color: colors.onAccent }]}>
                {toAnswer > 9 ? '9+' : toAnswer}
              </Text>
            </View>
          ) : null}
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.identity, { opacity: pressed ? 0.6 : 1 }]}
          onPress={openSwitcher}
          accessibilityRole="button"
          accessibilityLabel={strings.libraries.switchLabel(household.name)}
        >
          <Text
            style={[typography.subtitle, styles.greeting, { color: colors.text }]}
            numberOfLines={1}
          >
            {strings.library.greeting(firstName)}
          </Text>
          {/* The chevron is inline, so it follows the library name whatever its length. */}
          <Text style={[typography.meta, { color: colors.textMuted }]} numberOfLines={1}>
            {household.name}
            {'\u00a0'}
            <View style={styles.chevron}>
              <Icon name="chevron.down" size={11} color={colors.accent} />
            </View>
          </Text>
        </Pressable>
        <IconButton
          icon="plus"
          variant="filled"
          accessibilityLabel={strings.library.addButton}
          onPress={() => router.push('/add')}
        />
      </View>

      {showHome ? (
        <View style={styles.hero}>
          <Text
            style={[typography.display, styles.headline, { color: colors.text }]}
            accessibilityRole="header"
          >
            {strings.library.headline(home.total)}
          </Text>
          {home.lentOut > 0 || home.toRead > 0 || toReturn > 0 ? (
            <View style={styles.pills}>
              {home.lentOut > 0 ? (
                <HomePill
                  tone="accent"
                  label={strings.library.lentOut(home.lentOut)}
                  hint={strings.library.lentOutHint}
                  onPress={() => openFiltered({ status: 'lent_out' })}
                />
              ) : null}
              {home.toRead > 0 ? (
                <HomePill
                  tone="butter"
                  label={strings.library.toRead(home.toRead)}
                  hint={strings.library.toReadHint}
                  onPress={() => openFiltered({ read: 'to_read' })}
                />
              ) : null}
              {toReturn > 0 ? (
                <HomePill
                  tone="sage"
                  label={strings.library.toReturn(toReturn)}
                  hint={strings.library.toReturnHint}
                  onPress={() => router.push('/loans')}
                />
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={[styles.field, { backgroundColor: colors.surface, borderColor: colors.line }]}>
        <Icon name="magnifyingglass" size={16} color={colors.textFaint} />
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder={strings.library.searchPlaceholder}
          placeholderTextColor={colors.textFaint}
          selectionColor={colors.accent}
          accessibilityLabel={strings.library.searchLabel}
          style={[typography.body, styles.input, { color: colors.text }]}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          clearButtonMode="while-editing"
          returnKeyType="search"
        />
        {isFetching && !refreshing ? (
          <ActivityIndicator size="small" color={colors.textFaint} />
        ) : null}
      </View>

      {filtersOpen ? (
        <>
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
                <View style={[styles.chipRule, { backgroundColor: colors.line }]} />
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
        </>
      ) : null}

      {data?.source === 'database' ? (
        <View style={styles.notice} accessibilityLiveRegion="polite">
          <Icon name="exclamationmark.circle" size={14} color={colors.textMuted} />
          <Text style={[typography.meta, styles.noticeText, { color: colors.textMuted }]}>
            {strings.library.fallbackNotice}
          </Text>
        </View>
      ) : null}
      {showHome && home.pile.length > 0 ? (
        <View style={styles.section}>
          <HomeSectionTitle
            title={strings.library.pileTitle}
            action={{
              label: strings.library.seeAll,
              accessibilityLabel: strings.library.seeAllPile,
              onPress: () => openFiltered({ read: 'to_read' }),
            }}
          />
        </View>
      ) : null}
    </View>
  );

  const shelves = (
    <View style={styles.shelves}>
      {showHome && home.pile.length > 0 ? (
        <PileShelf
          items={home.pile}
          readStatusOf={(item) => readStatusOf(item, activeMember.id)}
          onOpen={openCopy}
        />
      ) : null}
      {showHome && home.total > home.recent.length ? (
        <View style={styles.padded}>
          <HomeSectionTitle title={strings.library.recentTitle} note={home.recent[0]?.location} />
          <RecentRow
            items={home.recent}
            readStatusOf={(item) => readStatusOf(item, activeMember.id)}
            onOpen={openCopy}
            width={contentWidth}
          />
        </View>
      ) : null}
      <View style={[styles.padded, styles.listHead]}>
        {showHome ? <HomeSectionTitle title={strings.library.allTitle} /> : null}
        <View style={styles.countRow}>
          <Text style={[typography.meta, styles.count, { color: colors.textFaint }]}>
            {docs.length > 0 ? strings.library.count(docs.length) : ''}
          </Text>
          <IconButton
            icon={
              filtersOpen
                ? 'line.3.horizontal.decrease.circle.fill'
                : 'line.3.horizontal.decrease.circle'
            }
            badge={filtersOpen ? 0 : activeFilterCount}
            selected={filtersOpen}
            accessibilityLabel={strings.library.filtersButton(activeFilterCount, filtersOpen)}
            onPress={() => setFiltersOpen((open) => !open)}
          />
          <IconButton
            icon={view === 'grid' ? 'list.bullet' : 'square.grid.3x2'}
            accessibilityLabel={
              view === 'grid' ? strings.library.listView : strings.library.gridView
            }
            onPress={() => setView(view === 'grid' ? 'list' : 'grid')}
          />
        </View>
      </View>
    </View>
  );

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <FlatList
        key={view}
        data={docs}
        keyExtractor={(doc) => doc.copy_id}
        numColumns={view === 'grid' ? GRID_COLUMNS : 1}
        columnWrapperStyle={view === 'grid' ? styles.gridRow : undefined}
        renderItem={({ item }) =>
          view === 'grid' ? (
            <LibraryGridItem
              doc={item}
              readStatus={readStatusOf(item, activeMember.id)}
              onPress={openCopy}
              loanLine={loanLineOf(item, household.id, loanLabels)}
              width={cellWidth}
            />
          ) : (
            <LibraryRow
              doc={item}
              readStatus={readStatusOf(item, activeMember.id)}
              onPress={openCopy}
              loanLine={loanLineOf(item, household.id, loanLabels)}
            />
          )
        }
        ItemSeparatorComponent={
          view === 'list'
            ? () => <View style={[styles.separator, { backgroundColor: colors.line }]} />
            : undefined
        }
        ListHeaderComponent={
          <>
            {header}
            {shelves}
          </>
        }
        ListEmptyComponent={emptyState}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => void refresh()}
            tintColor={colors.textFaint}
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
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  identity: {
    flex: 1,
    marginLeft: spacing.md,
  },
  greeting: {
    fontFamily: fonts.bodyBold,
  },
  hero: {
    gap: spacing.md,
    marginTop: spacing.md,
  },
  headline: {
    fontSize: 36,
    lineHeight: 38,
  },
  pills: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  section: {
    marginTop: spacing.lg,
  },
  shelves: {
    gap: spacing.xl,
    paddingBottom: spacing.md,
  },
  padded: {
    paddingHorizontal: spacing.xl,
    gap: spacing.md,
  },
  listHead: {
    gap: spacing.sm,
  },
  chevron: {
    width: 12,
    height: 11,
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
  badge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 10,
    lineHeight: 14,
  },
  field: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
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
    gap: spacing.xl,
  },
  gridRow: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
  },
  separator: {
    height: hairline,
    marginLeft: LIST_SEPARATOR_INSET,
  },
});
