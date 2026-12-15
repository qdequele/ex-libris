import type { ReadStatus } from '@exlibris/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { afterLoanWrite, useMemberReads, useMyLoans } from '@/hooks/use-phase3';
import { setReadStatus } from '@/lib/copies';
import { errorMessage } from '@/lib/error-message';
import { allLoans, fetchBorrowedCopy, returnLoan } from '@/lib/loans';
import { loanActions } from '@/lib/loan-state';
import { queryClient, queryKeys } from '@/lib/query-client';
import { applyReadStatus, localIsoDate, type ReadRow } from '@/lib/read-status';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Button } from './button';
import { loanStateLines, useRespondToLoan } from './copy-loan';
import { ReadStatusPicker } from './read-status-picker';
import { ReviewsSection } from './reviews-section';
import { StateMessage } from './state-message';

/** Who lent it, for the confirmation. */
function lenderOf(loan: { lender_name: string | null }): string {
  return loan.lender_name ?? strings.notifications.yourFriend;
}

/**
 * A copy lent to me: what it is, who lent it, until when. Not editable, it is not mine, except
 * the active profile's reading status: reads attach to the work, not to the copy. An active loan
 * is read through `borrowed_copy`; a proposal not accepted yet only through `my_loans`.
 */
export function BorrowedCopy({ copyId, loanId }: { copyId: string; loanId: string }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const loans = useMyLoans();
  const borrowed = useQuery({
    queryKey: queryKeys.borrowedCopy(copyId),
    queryFn: ({ signal }) => fetchBorrowedCopy(copyId, signal),
    retry: false,
  });
  const respond = useRespondToLoan();
  const giveBack = useMutation({
    mutationFn: (id: string) => returnLoan(id),
    onSuccess: () => router.back(),
    onSettled: () => afterLoanWrite(),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  const { activeMember, me } = useHousehold();
  const readsKey = queryKeys.memberReads(activeMember.id);
  const reads = useMemberReads(activeMember.id);
  const readMutation = useMutation({
    mutationFn: ({ workKey, status }: { workKey: string; status: ReadStatus | null }) =>
      setReadStatus(activeMember.id, workKey, status),
    onMutate: async ({ workKey, status }) => {
      await queryClient.cancelQueries({ queryKey: readsKey });
      const previous = queryClient.getQueryData<ReadRow[]>(readsKey);
      queryClient.setQueryData<ReadRow[]>(readsKey, (current) =>
        applyReadStatus(current ?? [], activeMember.id, workKey, status, localIsoDate(new Date())),
      );
      return { previous };
    },
    onError: (error, _variables, context) => {
      queryClient.setQueryData(readsKey, context?.previous);
      Alert.alert(errorMessage(error));
    },
    // Also the library lists: "Prêtés par mes amis" shows this status.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['library'] }),
  });

  if (loans.isPending || borrowed.isPending) {
    return <StateMessage message={strings.common.loading} loading />;
  }
  if (loans.isError) {
    return (
      <StateMessage
        tone="error"
        message={strings.loans.loadError}
        hint={errorMessage(loans.error)}
        onRetry={() => void loans.refetch()}
      />
    );
  }
  const copy = borrowed.data?.loan.id === loanId ? borrowed.data : null;
  const loan = allLoans(loans.data).find((item) => item.id === loanId) ?? copy?.loan;
  if (!loan) return <StateMessage message={strings.copy.notFound} />;
  const actions = loanActions(loan, 'borrower');
  const book = copy
    ? {
        title: copy.title,
        authors: copy.authors,
        cover_url: copy.cover_url,
        work_key: copy.work_key,
      }
    : loan.book;
  const workKey = book.work_key;
  const myRead = workKey
    ? (reads.data?.find(
        (read) => read.work_key === workKey && read.member_id === activeMember.id,
      ) ?? null)
    : null;
  const activeName = activeMember.id === me.id ? null : activeMember.display_name;

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
    >
      <View style={styles.identity}>
        <BookCover uri={book.cover_url} title={book.title} authors={book.authors} width={132} />
        <Text
          style={[typography.heading, styles.centered, { color: colors.text }]}
          accessibilityRole="header"
        >
          {book.title}
        </Text>
        <Text style={[typography.subtitle, styles.centered, { color: colors.textMuted }]}>
          {book.authors.length > 0 ? book.authors.join(', ') : strings.book.unknownAuthor}
        </Text>
        {copy?.owner_library_name ? (
          <Text style={[typography.meta, styles.centered, { color: colors.textFaint }]}>
            {strings.borrowed.fromLibrary(copy.owner_library_name)}
          </Text>
        ) : null}
      </View>
      {workKey && reads.isSuccess ? (
        <View style={[styles.section, { borderTopColor: colors.line }]}>
          <Text style={[typography.kicker, { color: colors.textMuted }]} accessibilityRole="header">
            {strings.copy.yourReading(activeName)}
          </Text>
          <ReadStatusPicker
            status={myRead?.status ?? null}
            finishedAt={myRead?.finished_at ?? null}
            onChange={(status) => readMutation.mutate({ workKey, status })}
            label={strings.copy.yourReading(activeName)}
          />
        </View>
      ) : null}
      <View style={[styles.section, { borderTopColor: colors.line }]}>
        <Text style={[typography.kicker, { color: colors.textMuted }]} accessibilityRole="header">
          {strings.loan.section}
        </Text>
        {loanStateLines(loan).map((line, index) => (
          <Text
            key={line}
            style={[
              index === 0 ? typography.body : typography.meta,
              { color: index === 0 ? colors.text : colors.textMuted },
            ]}
          >
            {line}
          </Text>
        ))}
        {actions.respond ? (
          <View style={styles.buttons}>
            <Button
              label={strings.loan.accept}
              loading={respond.isPending && respond.variables?.accept === true}
              onPress={() => respond.mutate({ loanId: loan.id, accept: true })}
            />
            <Button
              label={strings.loan.decline}
              variant="secondary"
              loading={respond.isPending && respond.variables?.accept === false}
              onPress={() => respond.mutate({ loanId: loan.id, accept: false })}
            />
          </View>
        ) : null}
        {actions.markReturned ? (
          <Button
            label={strings.loan.markReturned}
            icon="arrow.uturn.backward"
            variant="secondary"
            loading={giveBack.isPending}
            onPress={() =>
              Alert.alert(
                strings.loan.givenBackTitle,
                strings.loan.givenBackMessage(lenderOf(loan)),
                [
                  { text: strings.common.cancel, style: 'cancel' },
                  { text: strings.loan.markReturned, onPress: () => giveBack.mutate(loan.id) },
                ],
              )
            }
          />
        ) : null}
        <Text style={[typography.meta, { color: colors.textFaint }]}>{strings.loan.readOnly}</Text>
      </View>
      {workKey ? (
        <View style={[styles.section, { borderTopColor: colors.line }]}>
          <Text style={[typography.kicker, { color: colors.textMuted }]} accessibilityRole="header">
            {strings.reviews.section}
          </Text>
          <ReviewsSection
            workKey={workKey}
            book={{ title: book.title, authors: book.authors, coverUrl: book.cover_url }}
          />
        </View>
      ) : null}
    </ScrollView>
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
  section: {
    gap: spacing.sm,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  buttons: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
});
