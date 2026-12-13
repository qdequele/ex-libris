import type { ReadStatus } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useMemo, useRef, useState, type ReactElement } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AlphabetIndex, AuthorRow, LetterHeader } from '@/components/author-directory';
import { Avatar } from '@/components/avatar';
import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { HomePill, HomeSectionTitle, PileShelf, RecentRow } from '@/components/library-home';
import { ListsShelf } from '@/components/reading-list';
import { LIST_SEPARATOR_INSET, LibraryGridItem, LibraryRow } from '@/components/library-item';
import { StateMessage } from '@/components/state-message';
import { useLibraryOverview, useLibrarySearch } from '@/hooks/use-library';
import { afterLibraryWrite, updateCachedLibrary } from '@/hooks/use-library-writes';
import { useMyLoans, useNotifications } from '@/hooks/use-phase3';
import { useFriendRequests } from '@/hooks/use-social';
import { usePreference } from '@/hooks/use-preference';
import { useReadingLists } from '@/hooks/use-reading-lists';
import { authorDirectory, type AuthorEntry } from '@/lib/author-directory';
import { setReadStatusMany, syncLibraryIndex } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { isBorrowedDoc, loanLineOf, type LibraryItem } from '@/lib/library-docs';
import { hasActiveFilters, READ_FILTERS } from '@/lib/library-filters';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { libraryHome } from '@/lib/library-home';
import { roleOf, segmentLoans } from '@/lib/loan-state';
import { allLoans } from '@/lib/loans';
import { preferenceKeys } from '@/lib/preferences';
import { queryClient, queryKeys } from '@/lib/query-client';
import { readStatusOf, withReadStatus } from '@/lib/read-status';
import { encodeListBooks } from '@/lib/reading-list-params';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { fonts, hairline, hitSlop, radius, spacing, typography, useColors } from '@/theme';

const VIEW_MODES = ['grid', 'list', 'authors'] as const;
const GRID_COLUMNS = 3;
const NO_DOCS: LibraryItem[] = [];

type AuthorSectionData = { letter: string; data: AuthorEntry<LibraryItem>[] };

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

  // Filters stay folded away until asked for, even when one is on: a count on the button says so.
  const activeFilterCount =
    (filters.scope === 'borrowed' ? 1 : 0) +
    (filters.read !== 'all' ? 1 : 0) +
    (filters.location !== null ? 1 : 0) +
    (filters.status !== null ? 1 : 0);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const docs = data?.items ?? NO_DOCS;
  const lists = useReadingLists();
  // Picking several books (copy ids), or null outside that mode.
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const selecting = selection !== null;
  const picked = useMemo(
    () => (selection ? docs.filter((doc) => selection.has(doc.copy_id)) : NO_DOCS),
    [docs, selection],
  );
  // One entry per work: two copies of a book are one book to mark or list.
  const pickedWorks = useMemo(() => {
    const works = new Map<string, LibraryItem>();
    for (const doc of picked)
      if (doc.work_key && !works.has(doc.work_key)) works.set(doc.work_key, doc);
    return [...works.values()];
  }, [picked]);
  const authorsView = view === 'authors';
  const sectionListRef = useRef<SectionList<AuthorEntry<LibraryItem>, AuthorSectionData>>(null);
  // The directory of the books on screen: the search and the filters apply to it too.
  const authorSections = useMemo((): AuthorSectionData[] => {
    if (!authorsView) return [];
    const directory = authorDirectory(docs);
    const sections = directory.sections.map((section) => ({
      letter: section.letter,
      data: section.authors,
    }));
    if (directory.unknown.length > 0) {
      sections.push({
        letter: strings.authors.unknownLetter,
        data: [
          {
            key: '',
            display: strings.authors.unknown,
            sortKey: '',
            letter: strings.authors.unknownLetter,
            books: directory.unknown,
          },
        ],
      });
    }
    return sections;
  }, [authorsView, docs]);
  const authorCount = authorSections.reduce(
    (total, section) => total + section.data.filter((author) => author.key !== '').length,
    0,
  );
  const authorRowCount = authorSections.reduce((total, section) => total + section.data.length, 0);
  const borrowedScope = filters.scope === 'borrowed';
  const filtered = query !== '' || hasActiveFilters(filters);
  const loanLabels = { lentTo: strings.borrowed.lentTo, lentBy: strings.borrowed.lentBy };
  const contentWidth = width - spacing.xl * 2;
  const cellWidth = Math.floor((contentWidth - spacing.lg * (GRID_COLUMNS - 1)) / GRID_COLUMNS);
  // The home (counts and shelves) shows on the whole library only, not on a search.
  const showHome = !filtered && !borrowedScope && home.total > 0;
  const firstName = activeMember.display_name.trim().split(/\s+/)[0] ?? '';
  const openFiltered = (update: Parameters<typeof libraryFiltersStore.update>[0]) =>
    libraryFiltersStore.update(update);

  async function refresh() {
    setRefreshing(true);
    // Push pending changes to the index first, so the refreshed list is complete.
    await syncLibraryIndex();
    await refetch();
    setRefreshing(false);
  }

  const openSwitcher = () => router.push('/libraries');

  const openAuthor = (key: string, name: string) =>
    router.push({ pathname: '/library/author', params: { key, name } });

  const jumpToLetter = (sectionIndex: number) =>
    sectionListRef.current?.scrollToLocation({
      sectionIndex,
      itemIndex: 0,
      viewOffset: 0,
      animated: true,
    });

  const toggleCopy = (doc: LibraryItem) =>
    setSelection((current) => {
      if (!current) return current;
      const next = new Set(current);
      if (next.has(doc.copy_id)) next.delete(doc.copy_id);
      else next.add(doc.copy_id);
      return next;
    });

  const readMany = useMutation({
    mutationFn: ({ workKeys, status }: { workKeys: string[]; status: ReadStatus | null }) =>
      setReadStatusMany(activeMember.id, workKeys, status),
    onMutate: ({ workKeys, status }) => {
      const keys = new Set(workKeys);
      return updateCachedLibrary(household.id, (items) =>
        items.map((doc) =>
          keys.has(doc.work_key) ? withReadStatus(doc, activeMember.id, status) : doc,
        ),
      );
    },
    onSuccess: () => setSelection(null),
    onError: (mutationError, _variables, rollback) => {
      rollback?.();
      Alert.alert(errorMessage(mutationError));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.memberReads(activeMember.id) });
      void afterLibraryWrite(household.id);
    },
  });

  const askReadStatus = () => {
    const workKeys = pickedWorks.map((doc) => doc.work_key);
    if (workKeys.length === 0) return;
    const pick = (status: ReadStatus | null) => readMany.mutate({ workKeys, status });
    Alert.alert(
      strings.selection.statusTitle(workKeys.length),
      strings.selection.statusMessage(activeMember.display_name),
      [
        { text: strings.readStatus.read, onPress: () => pick('read') },
        { text: strings.readStatus.reading, onPress: () => pick('reading') },
        { text: strings.readStatus.to_read, onPress: () => pick('to_read') },
        { text: strings.selection.clearStatus, style: 'destructive', onPress: () => pick(null) },
        { text: strings.common.cancel, style: 'cancel' },
      ],
    );
  };

  const addPickedToList = () => {
    if (pickedWorks.length === 0) return;
    router.push({
      pathname: '/list-add',
      params: {
        books: encodeListBooks(
          pickedWorks.map((doc) => ({
            workKey: doc.work_key,
            title: doc.title,
            authors: doc.authors,
            coverUrl: doc.cover_url,
          })),
        ),
      },
    });
    setSelection(null);
  };

  const allPicked = selecting && docs.length > 0 && picked.length === docs.length;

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
        <Pressable
          onPress={() => router.push('/settings')}
          hitSlop={hitSlop}
          accessibilityRole="button"
          accessibilityLabel={strings.library.profileButton(
            activeMember.id === me.id ? strings.profiles.you : activeMember.display_name,
            toAnswer,
          )}
          style={({ pressed }) => [styles.profile, { opacity: pressed ? 0.7 : 1 }]}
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
      {showHome && !authorsView && home.pile.length > 0 ? (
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
      {showHome && !authorsView && home.pile.length > 0 ? (
        <PileShelf
          items={home.pile}
          readStatusOf={(item) => readStatusOf(item, activeMember.id)}
          onOpen={openCopy}
        />
      ) : null}
      {showHome && !authorsView && (lists.data?.length ?? 0) > 0 ? (
        <View style={styles.listsShelf}>
          <View style={styles.padded}>
            <HomeSectionTitle
              title={strings.lists.homeTitle}
              action={{
                label: strings.lists.seeAll,
                accessibilityLabel: strings.lists.seeAllLabel,
                onPress: () => router.push('/lists'),
              }}
            />
          </View>
          <ListsShelf
            lists={lists.data ?? []}
            onOpen={(listId) => router.push({ pathname: '/lists/[listId]', params: { listId } })}
          />
        </View>
      ) : null}
      {showHome && !authorsView && home.total > home.recent.length ? (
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
        {selecting ? (
          <View style={styles.countRow}>
            <Text
              style={[typography.label, styles.count, { color: colors.text }]}
              accessibilityLiveRegion="polite"
            >
              {strings.selection.count(picked.length)}
            </Text>
            <Pressable
              onPress={() =>
                setSelection(allPicked ? new Set() : new Set(docs.map((doc) => doc.copy_id)))
              }
              hitSlop={hitSlop}
              accessibilityRole="button"
              accessibilityLabel={
                allPicked ? strings.selection.noneLabel : strings.selection.allLabel
              }
            >
              <Text style={[typography.label, { color: colors.accent }]}>
                {allPicked ? strings.selection.none : strings.selection.all}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setSelection(null)}
              hitSlop={hitSlop}
              accessibilityRole="button"
            >
              <Text style={[typography.label, { color: colors.accent }]}>
                {strings.selection.cancel}
              </Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.countRow}>
            <Text style={[typography.meta, styles.count, { color: colors.textFaint }]}>
              {docs.length === 0
                ? ''
                : authorsView
                  ? strings.authors.count(authorCount)
                  : strings.library.count(docs.length)}
            </Text>
            {!authorsView && docs.length > 0 ? (
              <IconButton
                icon="checkmark.circle"
                accessibilityLabel={strings.selection.start}
                onPress={() => setSelection(new Set())}
              />
            ) : null}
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
              icon="person.2"
              selected={authorsView}
              accessibilityLabel={strings.authors.view}
              onPress={() => setView(authorsView ? 'grid' : 'authors')}
            />
            <IconButton
              icon={view === 'grid' ? 'list.bullet' : 'square.grid.3x2'}
              accessibilityLabel={
                view === 'grid' ? strings.library.listView : strings.library.gridView
              }
              onPress={() => setView(view === 'grid' ? 'list' : 'grid')}
            />
          </View>
        )}
      </View>
    </View>
  );

  const refreshControl = (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      tintColor={colors.textFaint}
    />
  );

  if (authorsView) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
        <SectionList
          ref={sectionListRef}
          sections={authorSections}
          keyExtractor={(author) => author.key || 'unknown'}
          renderItem={({ item }) => (
            <AuthorRow
              authorKey={item.key}
              name={item.display}
              books={item.books}
              onPress={openAuthor}
            />
          )}
          renderSectionHeader={({ section }) => <LetterHeader letter={section.letter} />}
          stickySectionHeadersEnabled={false}
          // Every row is laid out, so the A–Z index can jump anywhere.
          initialNumToRender={Math.max(authorRowCount + authorSections.length, 10)}
          onScrollToIndexFailed={() => undefined}
          ListHeaderComponent={
            <>
              {header}
              {shelves}
            </>
          }
          ListEmptyComponent={emptyState}
          refreshControl={refreshControl}
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl * 2 }}
        />
        <AlphabetIndex
          letters={authorSections.map((section) => section.letter)}
          onJump={jumpToLetter}
        />
      </View>
    );
  }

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
              onPress={selecting ? toggleCopy : openCopy}
              loanLine={loanLineOf(item, household.id, loanLabels)}
              width={cellWidth}
              selected={selection ? selection.has(item.copy_id) : undefined}
            />
          ) : (
            <LibraryRow
              doc={item}
              readStatus={readStatusOf(item, activeMember.id)}
              onPress={selecting ? toggleCopy : openCopy}
              loanLine={loanLineOf(item, household.id, loanLabels)}
              selected={selection ? selection.has(item.copy_id) : undefined}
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
        refreshControl={refreshControl}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={[
          view === 'grid' ? styles.gridContent : null,
          { paddingBottom: insets.bottom + spacing.xxl * (selecting ? 4 : 2) },
        ]}
      />
      {selecting ? (
        <View
          style={[
            styles.selectionBar,
            {
              backgroundColor: colors.bg,
              borderTopColor: colors.line,
              paddingBottom: insets.bottom + spacing.md,
            },
          ]}
        >
          <View style={styles.selectionAction}>
            <Button
              label={strings.selection.status}
              variant="secondary"
              icon="book"
              disabled={pickedWorks.length === 0}
              loading={readMany.isPending}
              onPress={askReadStatus}
            />
          </View>
          <View style={styles.selectionAction}>
            <Button
              label={strings.selection.addToList}
              icon="text.badge.plus"
              disabled={pickedWorks.length === 0}
              onPress={addPickedToList}
            />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  selectionBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: hairline,
  },
  selectionAction: {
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
  },
  profile: {
    marginLeft: spacing.sm,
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
  listsShelf: {
    gap: spacing.md,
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
