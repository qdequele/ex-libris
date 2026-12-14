import type { HouseholdMember, ReadStatus } from '@exlibris/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams, usePathname } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { BackHeader } from '@/components/back-header';
import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { BorrowedCopy } from '@/components/borrowed-copy';
import { CatalogueSuggestionCard } from '@/components/catalogue-suggestion';
import { CopyLoanSection, CopyRequests, ProvenanceTimeline } from '@/components/copy-loan';
import { DisclosureRow, RowGroup } from '@/components/disclosure';
import { Icon } from '@/components/icon';
import { IconButton } from '@/components/icon-button';
import { ReadStatusPicker } from '@/components/read-status-picker';
import { ReviewsSection, StarsLine } from '@/components/reviews-section';
import { StateMessage } from '@/components/state-message';
import { Sticker } from '@/components/sticker';
import { TextField } from '@/components/text-field';
import { WhoHasSection } from '@/components/who-has';
import { afterLibraryWrite, updateCachedLibrary } from '@/hooks/use-library-writes';
import { useMyContext } from '@/hooks/use-my-context';
import { useReadingLists } from '@/hooks/use-reading-lists';
import { useWorkReviews } from '@/hooks/use-social';
import {
  deleteCopy,
  fetchCopy,
  setReadStatus,
  updateCopyLocation,
  type CopyDetail,
} from '@/lib/copies';
import { appErrorKind } from '@/lib/errors';
import { errorMessage } from '@/lib/error-message';
import { showMenu, type MenuOption } from '@/lib/menu';
import { queryClient, queryKeys } from '@/lib/query-client';
import { applyReadStatus, localIsoDate, withReadStatus, type ReadRow } from '@/lib/read-status';
import { encodeListBooks } from '@/lib/reading-list-params';
import { listsWith } from '@/lib/reading-list-state';
import { useHousehold } from '@/providers/household';
import { formatDate, strings } from '@/strings';
import { radius, spacing, typography, useColors } from '@/theme';

/** "Fiche exemplaire": one physical copy, its location and the household's reading statuses. */
export default function CopyRoute() {
  const { copyId, loanId } = useLocalSearchParams<{ copyId: string; loanId?: string }>();
  const tabRoot = usePathname().startsWith('/loans') ? '/loans' : '/library';
  if (loanId) {
    return (
      <>
        <BackHeader fallback={tabRoot} />
        <BorrowedCopy copyId={copyId} loanId={loanId} />
      </>
    );
  }
  return <CopyScreen copyId={copyId} tabRoot={tabRoot} />;
}

function CopyScreen({ copyId, tabRoot }: { copyId: string; tabRoot: '/library' | '/loans' }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household, activeMember, me } = useHousehold();
  const memberIds = household.members.map((member) => member.id);
  const copyKey = queryKeys.copy(copyId);
  const { data: context } = useMyContext();
  const libraryCount = context?.households.length ?? 1;
  const readingLists = useReadingLists();

  const detail = useQuery({
    queryKey: copyKey,
    queryFn: ({ signal }) => fetchCopy(copyId, memberIds, signal),
  });

  const readMutation = useMutation({
    mutationFn: ({ workKey, status }: { workKey: string; status: ReadStatus | null }) =>
      setReadStatus(activeMember.id, workKey, status),
    onMutate: async ({ workKey, status }) => {
      await queryClient.cancelQueries({ queryKey: copyKey });
      const previous = queryClient.getQueryData<CopyDetail | null>(copyKey);
      queryClient.setQueryData<CopyDetail | null>(copyKey, (current) =>
        current
          ? {
              ...current,
              reads: applyReadStatus(
                current.reads,
                activeMember.id,
                workKey,
                status,
                localIsoDate(new Date()),
              ),
            }
          : current,
      );
      const rollbackLibrary = updateCachedLibrary(household.id, (items) =>
        items.map((doc) =>
          doc.work_key === workKey ? withReadStatus(doc, activeMember.id, status) : doc,
        ),
      );
      return { previous, rollbackLibrary };
    },
    onError: (error, _variables, context) => {
      if (context) {
        queryClient.setQueryData(copyKey, context.previous);
        context.rollbackLibrary();
      }
      Alert.alert(errorMessage(error));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: copyKey });
      void afterLibraryWrite(household.id);
    },
  });

  const removeMutation = useMutation({
    mutationFn: () => deleteCopy(copyId),
    onSuccess: () => {
      updateCachedLibrary(household.id, (items) => items.filter((doc) => doc.copy_id !== copyId));
      queryClient.removeQueries({ queryKey: copyKey });
      void afterLibraryWrite(household.id);
      router.back();
    },
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  // Rare actions live behind "…": the page keeps one main button.
  function openMore() {
    const options: MenuOption[] = [];
    const current = detail.data?.copy;
    if (current && libraryCount > 1 && current.household_id === household.id) {
      options.push({
        label: strings.copy.move,
        onPress: () => {
          if (current.status !== 'home') {
            Alert.alert(strings.copy.moveUnavailable);
            return;
          }
          router.push({
            pathname: '/move-copy',
            params: {
              copyId: current.id,
              householdId: current.household_id,
              title: current.title_snapshot,
            },
          });
        },
      });
    }
    options.push({ label: strings.copy.deleteAction, destructive: true, onPress: confirmDelete });
    showMenu(options);
  }

  function confirmDelete() {
    const title = detail.data?.copy.title_snapshot ?? '';
    Alert.alert(strings.copy.deleteTitle, strings.copy.deleteMessage(title), [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.common.delete,
        style: 'destructive',
        onPress: () => removeMutation.mutate(),
      },
    ]);
  }

  if (detail.isPending) {
    return (
      <>
        <BackHeader fallback={tabRoot} />
        <StateMessage message={strings.common.loading} loading />
      </>
    );
  }
  if (detail.isError || detail.data === null) {
    const missing = detail.data === null || appErrorKind(detail.error) === 'not_found';
    return (
      <>
        <BackHeader fallback={tabRoot} />
        <StateMessage
          tone={missing ? 'neutral' : 'error'}
          message={missing ? strings.copy.notFound : strings.copy.loadError}
          hint={detail.isError && !missing ? errorMessage(detail.error) : undefined}
          onRetry={missing ? undefined : () => void detail.refetch()}
        />
      </>
    );
  }

  const { copy, reads } = detail.data;
  const workKey = copy.work_key;
  const myRead = reads.find((read) => read.member_id === activeMember.id) ?? null;
  const otherMembers = household.members.filter((member) => member.id !== activeMember.id);
  const activeName = activeMember.id === me.id ? null : activeMember.display_name;
  const inLists = workKey
    ? listsWith(readingLists.data ?? [], workKey).map((list) => list.name)
    : [];
  const otherReaders = otherMembers
    .filter((member) =>
      reads.some((read) => read.member_id === member.id && read.status === 'read'),
    )
    .map((member) => (member.id === me.id ? strings.profiles.you : member.display_name));

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
    >
      <BackHeader
        fallback={tabRoot}
        right={
          <IconButton
            icon="ellipsis"
            accessibilityLabel={strings.copy.more}
            onPress={openMore}
            disabled={removeMutation.isPending}
          />
        }
      />
      <View style={styles.identity}>
        <BookCover
          uri={copy.cover_url_snapshot}
          isbn={copy.isbn}
          title={copy.title_snapshot}
          authors={copy.authors_snapshot}
          width={112}
        />
        <Text
          style={[typography.heading, styles.centered, { color: colors.text }]}
          accessibilityRole="header"
        >
          {copy.title_snapshot}
        </Text>
        <Text style={[typography.subtitle, styles.centered, { color: colors.textMuted }]}>
          {copy.authors_snapshot.length > 0
            ? copy.authors_snapshot.join(', ')
            : strings.book.unknownAuthor}
        </Text>
        {copy.ol_work_id ? null : (
          <Sticker label={strings.copy.custom} tone="butter" tilt={-3} style={styles.badge} />
        )}
      </View>

      {copy.custom_book_id ? (
        <CatalogueSuggestionCard copyId={copy.id} householdId={copy.household_id} />
      ) : null}

      <View style={styles.actions}>
        {workKey ? (
          <ReadStatusPicker
            status={myRead?.status ?? null}
            finishedAt={myRead?.finished_at ?? null}
            onChange={(status) => readMutation.mutate({ workKey, status })}
            label={strings.copy.yourReading(activeName)}
          />
        ) : null}
        {/* Lending is the book page's main action after reading. */}
        <CopyLoanSection
          copyId={copy.id}
          copyStatus={copy.status}
          bookTitle={copy.title_snapshot}
        />
        <CopyRequests copyId={copy.id} />
      </View>

      {workKey ? <ReviewCard workKey={workKey} /> : null}

      <RowGroup>
        <DisclosureRow
          label={strings.copy.location}
          value={copy.location ?? strings.copy.notSet}
          invite={!copy.location}
        >
          <LocationEditor copyId={copy.id} householdId={household.id} location={copy.location} />
        </DisclosureRow>
        {workKey ? (
          <DisclosureRow
            label={strings.lists.homeTitle}
            value={inLists.length > 0 ? inLists.join(', ') : strings.lists.addToList}
            invite={inLists.length === 0}
            onPress={() =>
              router.push({
                pathname: '/list-add',
                params: {
                  books: encodeListBooks([
                    {
                      workKey,
                      title: copy.title_snapshot,
                      authors: copy.authors_snapshot,
                      coverUrl: copy.cover_url_snapshot,
                    },
                  ]),
                },
              })
            }
          />
        ) : null}
        {otherMembers.length > 0 ? (
          <DisclosureRow
            label={strings.copy.atHome}
            value={otherReaders.length > 0 ? strings.copy.readBy(otherReaders) : null}
          >
            {otherMembers.map((member) => (
              <MemberReading
                key={member.id}
                member={member}
                isMe={member.id === me.id}
                read={reads.find((read) => read.member_id === member.id) ?? null}
              />
            ))}
          </DisclosureRow>
        ) : null}
        {copy.ol_work_id && workKey ? (
          <DisclosureRow label={strings.copy.atFriends}>
            <WhoHasSection workKey={workKey} />
          </DisclosureRow>
        ) : null}
        <DisclosureRow label={strings.copy.history}>
          <ProvenanceTimeline copyId={copy.id} />
        </DisclosureRow>
      </RowGroup>

      <Text style={[typography.meta, styles.centered, { color: colors.textFaint }]}>
        {[
          copy.isbn ? `${strings.copy.isbn} ${copy.isbn}` : null,
          strings.copy.addedOn(formatDate(copy.created_at)),
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
    </ScrollView>
  );
}

/**
 * "Ton avis": the active profile's stars and words, or an invitation to write them. Touching the
 * card unfolds the form and the reviews of the other members and of friends.
 */
function ReviewCard({ workKey }: { workKey: string }) {
  const colors = useColors();
  const { activeMember, me } = useHousehold();
  const reviews = useWorkReviews(workKey);
  const [open, setOpen] = useState(false);
  const mine = reviews.data?.reviews.find((review) => review.member_id === activeMember.id) ?? null;
  const others = (reviews.data?.count ?? 0) - (mine ? 1 : 0);
  const name = activeMember.id === me.id ? null : activeMember.display_name;
  return (
    <View style={[styles.review, { backgroundColor: colors.surface, borderColor: colors.line }]}>
      <Pressable
        onPress={() => setOpen((current) => !current)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={strings.reviews.yours(name)}
        style={({ pressed }) => [styles.reviewHead, { opacity: pressed ? 0.6 : 1 }]}
      >
        <View style={styles.reviewTitle}>
          <Text style={[typography.subtitle, styles.flex, { color: colors.text }]}>
            {strings.reviews.yours(name)}
          </Text>
          {mine?.rating ? <StarsLine rating={mine.rating} /> : null}
          <Icon name={open ? 'chevron.up' : 'chevron.down'} size={13} color={colors.textFaint} />
        </View>
        {open ? null : mine?.comment ? (
          <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={3}>
            {strings.reviews.quoted(mine.comment)}
          </Text>
        ) : mine?.rating ? null : (
          <Text style={[typography.body, { color: colors.accent }]}>{strings.reviews.invite}</Text>
        )}
        {!open && others > 0 ? (
          <Text style={[typography.meta, { color: colors.textFaint }]}>
            {strings.reviews.othersCount(others)}
          </Text>
        ) : null}
      </Pressable>
      {open ? (
        <View style={styles.reviewBody}>
          <ReviewsSection workKey={workKey} />
        </View>
      ) : null}
    </View>
  );
}

function MemberReading({
  member,
  isMe,
  read,
}: {
  member: HouseholdMember;
  isMe: boolean;
  read: ReadRow | null;
}) {
  const colors = useColors();
  const name = isMe ? strings.profiles.you : member.display_name;
  const status = read
    ? read.status === 'read' && read.finished_at
      ? strings.readStatus.readOn(formatDate(read.finished_at))
      : strings.readStatus[read.status]
    : strings.readStatus.none;
  return (
    <View style={styles.member} accessible accessibilityLabel={`${name} : ${status}`}>
      <Avatar name={member.display_name} size={32} />
      <Text style={[typography.body, styles.memberName, { color: colors.text }]} numberOfLines={1}>
        {name}
      </Text>
      <Text style={[typography.meta, { color: read ? colors.accent : colors.textFaint }]}>
        {status}
      </Text>
    </View>
  );
}

function LocationEditor({
  copyId,
  householdId,
  location,
}: {
  copyId: string;
  householdId: string;
  location: string | null;
}) {
  const colors = useColors();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(location ?? '');

  const save = useMutation({
    mutationFn: (next: string | null) => updateCopyLocation(copyId, next),
    onSuccess: (copy) => {
      queryClient.setQueryData<CopyDetail | null>(queryKeys.copy(copyId), (current) =>
        current ? { ...current, copy } : current,
      );
      updateCachedLibrary(householdId, (items) =>
        items.map((doc) => (doc.copy_id === copyId ? { ...doc, location: copy.location } : doc)),
      );
      setEditing(false);
      void afterLibraryWrite(householdId);
    },
  });

  if (!editing) {
    return (
      <View style={styles.locationRow}>
        <Text
          style={[
            typography.body,
            styles.locationText,
            { color: location ? colors.text : colors.textFaint },
          ]}
        >
          {location ?? strings.copy.notSet}
        </Text>
        <Button
          label={strings.common.edit}
          variant="plain"
          accessibilityHint={strings.copy.editLocation}
          onPress={() => {
            setValue(location ?? '');
            setEditing(true);
          }}
        />
      </View>
    );
  }

  return (
    <View style={styles.locationForm}>
      <TextField
        label={strings.copy.location}
        value={value}
        onChangeText={setValue}
        placeholder={strings.copy.locationPlaceholder}
        autoFocus
        maxLength={200}
        returnKeyType="done"
        onSubmitEditing={() => save.mutate(value.trim() || null)}
        error={save.isError ? errorMessage(save.error) : null}
      />
      <View style={styles.locationActions}>
        <Button label={strings.common.cancel} variant="plain" onPress={() => setEditing(false)} />
        <Button
          label={strings.common.save}
          loading={save.isPending}
          onPress={() => save.mutate(value.trim() || null)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  identity: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  centered: {
    textAlign: 'center',
  },
  badge: {
    alignSelf: 'center',
    marginTop: spacing.xs,
  },
  actions: {
    gap: spacing.md,
  },
  flex: {
    flex: 1,
  },
  review: {
    borderRadius: radius.md,
    borderWidth: 1,
  },
  reviewHead: {
    gap: spacing.sm,
    padding: spacing.lg,
  },
  reviewTitle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  reviewBody: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.lg,
  },
  member: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  memberName: {
    flex: 1,
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  locationText: {
    flex: 1,
  },
  locationForm: {
    gap: spacing.sm,
  },
  locationActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
});
