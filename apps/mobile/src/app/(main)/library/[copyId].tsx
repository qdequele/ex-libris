import type { HouseholdMember, ReadStatus } from '@exlibris/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams, usePathname } from 'expo-router';
import { useState, type ReactNode } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '@/components/avatar';
import { BackHeader } from '@/components/back-header';
import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { BorrowedCopy } from '@/components/borrowed-copy';
import { CatalogueSuggestionCard } from '@/components/catalogue-suggestion';
import { CopyLoanSection, CopyRequests, ProvenanceTimeline } from '@/components/copy-loan';
import { ReadStatusPicker } from '@/components/read-status-picker';
import { ReviewsSection } from '@/components/reviews-section';
import { StateMessage } from '@/components/state-message';
import { Sticker } from '@/components/sticker';
import { TextField } from '@/components/text-field';
import { WhoHasSection } from '@/components/who-has';
import { afterLibraryWrite, updateCachedLibrary } from '@/hooks/use-library-writes';
import { useMyContext } from '@/hooks/use-my-context';
import { useReadingLists } from '@/hooks/use-reading-lists';
import {
  deleteCopy,
  fetchCopy,
  setReadStatus,
  updateCopyLocation,
  type CopyDetail,
} from '@/lib/copies';
import { appErrorKind } from '@/lib/errors';
import { errorMessage } from '@/lib/error-message';
import { queryClient, queryKeys } from '@/lib/query-client';
import { applyReadStatus, localIsoDate, withReadStatus, type ReadRow } from '@/lib/read-status';
import { encodeListBooks } from '@/lib/reading-list-params';
import { listsWith } from '@/lib/reading-list-state';
import { useHousehold } from '@/providers/household';
import { formatDate, strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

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

  const screenOptions = <BackHeader fallback={tabRoot} />;

  if (detail.isPending) {
    return (
      <>
        {screenOptions}
        <StateMessage message={strings.common.loading} loading />
      </>
    );
  }
  if (detail.isError || detail.data === null) {
    const missing = detail.data === null || appErrorKind(detail.error) === 'not_found';
    return (
      <>
        {screenOptions}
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

  function confirmDelete() {
    Alert.alert(strings.copy.deleteTitle, strings.copy.deleteMessage(copy.title_snapshot), [
      { text: strings.common.cancel, style: 'cancel' },
      {
        text: strings.common.delete,
        style: 'destructive',
        onPress: () => removeMutation.mutate(),
      },
    ]);
  }

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      automaticallyAdjustKeyboardInsets
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
    >
      {screenOptions}
      <View style={styles.identity}>
        <BookCover
          uri={copy.cover_url_snapshot}
          isbn={copy.isbn}
          title={copy.title_snapshot}
          authors={copy.authors_snapshot}
          width={132}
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
        <Sticker
          label={copy.ol_work_id ? strings.copy.catalogue : strings.copy.custom}
          tone={copy.ol_work_id ? 'sage' : 'butter'}
          tilt={-3}
          style={styles.badge}
        />
      </View>

      {copy.custom_book_id ? (
        <CatalogueSuggestionCard copyId={copy.id} householdId={copy.household_id} />
      ) : null}

      <Section title={strings.copy.yourReading(activeName)}>
        <ReadStatusPicker
          status={myRead?.status ?? null}
          finishedAt={myRead?.finished_at ?? null}
          onChange={(status) => workKey && readMutation.mutate({ workKey, status })}
        />
      </Section>

      {workKey ? (
        <Section title={strings.lists.title}>
          {listsWith(readingLists.data ?? [], workKey).length > 0 ? (
            <Text style={[typography.body, { color: colors.textMuted }]}>
              {strings.lists.inLists(
                listsWith(readingLists.data ?? [], workKey).map((list) => list.name),
              )}
            </Text>
          ) : null}
          <Button
            label={strings.lists.addToList}
            variant="secondary"
            icon="text.badge.plus"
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
        </Section>
      ) : null}

      {/* Lending is the book page's main action after reading: no Prêts tab any more. */}
      <Section title={strings.loan.section}>
        <CopyLoanSection
          copyId={copy.id}
          copyStatus={copy.status}
          bookTitle={copy.title_snapshot}
        />
        <CopyRequests copyId={copy.id} />
      </Section>

      <Section title={strings.copy.householdReadings}>
        {otherMembers.length === 0 ? (
          <Text style={[typography.body, { color: colors.textFaint }]}>
            {strings.copy.noOtherProfile}
          </Text>
        ) : (
          otherMembers.map((member) => (
            <MemberReading
              key={member.id}
              member={member}
              isMe={member.id === me.id}
              read={reads.find((read) => read.member_id === member.id) ?? null}
            />
          ))
        )}
      </Section>

      <Section title={strings.copy.location}>
        <LocationEditor copyId={copy.id} householdId={household.id} location={copy.location} />
      </Section>

      <Section title={strings.copy.isbn}>
        <Text style={[typography.body, { color: copy.isbn ? colors.text : colors.textFaint }]}>
          {copy.isbn ?? strings.copy.notSet}
        </Text>
        <Text style={[typography.meta, { color: colors.textFaint }]}>
          {strings.copy.addedOn(formatDate(copy.created_at))}
        </Text>
      </Section>

      <Section title={strings.provenance.section}>
        <ProvenanceTimeline copyId={copy.id} />
      </Section>

      {workKey ? (
        <Section title={strings.reviews.section}>
          <ReviewsSection workKey={workKey} />
        </Section>
      ) : null}

      {copy.ol_work_id && workKey ? (
        <Section title={strings.whoHas.section}>
          <WhoHasSection workKey={workKey} />
        </Section>
      ) : null}

      {libraryCount > 1 && copy.household_id === household.id ? (
        <Button
          label={strings.copy.move}
          variant="secondary"
          icon="arrow.right.arrow.left"
          disabled={copy.status !== 'home'}
          accessibilityHint={copy.status !== 'home' ? strings.copy.moveUnavailable : undefined}
          onPress={() =>
            router.push({
              pathname: '/move-copy',
              params: {
                copyId: copy.id,
                householdId: copy.household_id,
                title: copy.title_snapshot,
              },
            })
          }
        />
      ) : null}

      <Button
        label={strings.copy.deleteAction}
        variant="danger"
        icon="trash"
        loading={removeMutation.isPending}
        onPress={confirmDelete}
      />
    </ScrollView>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={[styles.section, { borderTopColor: colors.line }]}>
      <Text style={[typography.kicker, { color: colors.textMuted }]} accessibilityRole="header">
        {title}
      </Text>
      {children}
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
    gap: spacing.xl,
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
  section: {
    gap: spacing.md,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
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
