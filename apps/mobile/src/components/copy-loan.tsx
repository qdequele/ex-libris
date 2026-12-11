import type { Loan, LoanType } from '@exlibris/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { afterLoanWrite, useMyLoans } from '@/hooks/use-phase3';
import { useAnswerBorrowRequest } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { inviteShareParams } from '@/lib/invite-route';
import {
  canLendCopy,
  daysLate,
  isOpenLoan,
  isOpenRequest,
  loanActions,
  roleOf,
} from '@/lib/loan-state';
import { cancelLoan, fetchProvenance, respondToLoan, returnLoan } from '@/lib/loans';
import { provenanceLines } from '@/lib/provenance';
import { queryKeys } from '@/lib/query-client';
import { formatDate, strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

import { Button } from './button';

/** The open loan or gift of a copy, among my loans (lent or borrowed). */
export function openLoanOf(loans: readonly Loan[], copyId: string): Loan | null {
  return loans.find((loan) => loan.copy_id === copyId && isOpenLoan(loan)) ?? null;
}

export function loanStateLines(loan: Loan): string[] {
  const lines: string[] = [];
  const name = loan.borrower_name;
  if (roleOf(loan) === 'borrower') {
    const lender = loan.lender_name ?? loan.from_household_name ?? strings.loan.someone;
    lines.push(
      loan.started_at
        ? strings.loan.borrowedSince(lender, formatDate(loan.started_at))
        : strings.loan.borrowedFrom(lender),
    );
  } else if (loan.status === 'pending') {
    if (!name) lines.push(strings.loan.lentByInvite);
    else
      lines.push(
        loan.type === 'gift' ? strings.loan.giftPending(name) : strings.loan.lentPending(name),
      );
  } else if (loan.status === 'active') {
    lines.push(
      strings.loan.lentSince(
        name ?? strings.loan.someone,
        formatDate(loan.started_at ?? loan.created_at),
      ),
    );
  }
  if (loan.type === 'loan' && loan.due_date) {
    const late = daysLate(loan);
    lines.push(late ? strings.loan.overdue(late) : strings.loan.due(formatDate(loan.due_date)));
  }
  if (loan.note) lines.push(strings.join.note(loan.note));
  return lines;
}

/** "Prêt" section of a copy of mine: its state and actions, or Prêter / Donner. */
export function CopyLoanSection({
  copyId,
  copyStatus,
  bookTitle,
}: {
  copyId: string;
  copyStatus: string;
  bookTitle: string;
}) {
  const colors = useColors();
  const loans = useMyLoans();
  const loan = loans.data ? openLoanOf(loans.data.lent, copyId) : null;

  const act = useMutation({
    mutationFn: async ({ kind, loanId }: { kind: 'return' | 'cancel'; loanId: string }) =>
      kind === 'return' ? returnLoan(loanId) : cancelLoan(loanId),
    onSettled: () => afterLoanWrite(copyId),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  if (loans.isPending) return null;
  if (loans.isError) {
    return (
      <Text style={[typography.meta, { color: colors.textFaint }]}>
        {errorMessage(loans.error)}
      </Text>
    );
  }

  if (!loan) {
    // A copy marked lent out by hand (Phase 1) has no loan record: nothing to offer here.
    if (!canLendCopy({ status: copyStatus }, [])) {
      return (
        <Text style={[typography.body, { color: colors.textMuted }]}>
          {strings.copyStatus[copyStatus as 'home' | 'lent_out' | 'given_away'] ?? copyStatus}
        </Text>
      );
    }
    const lend = (type: LoanType) =>
      router.push({ pathname: '/lend', params: { copyId, type, title: bookTitle } });
    return (
      <View style={styles.buttons}>
        <Button
          label={strings.loan.lend}
          icon="arrow.up.forward"
          variant="secondary"
          onPress={() => lend('loan')}
          style={styles.flex}
        />
        <Button
          label={strings.loan.give}
          icon="gift"
          variant="secondary"
          onPress={() => lend('gift')}
          style={styles.flex}
        />
      </View>
    );
  }

  const actions = loanActions(loan, 'lender');
  return (
    <View style={styles.state}>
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
      <View style={styles.buttons}>
        {actions.markReturned ? (
          <Button
            label={strings.loan.markReturned}
            icon="arrow.uturn.backward"
            loading={act.isPending}
            onPress={() =>
              Alert.alert(strings.loan.returnedTitle, strings.loan.returnedMessage, [
                { text: strings.common.cancel, style: 'cancel' },
                {
                  text: strings.loan.markReturned,
                  onPress: () => act.mutate({ kind: 'return', loanId: loan.id }),
                },
              ])
            }
          />
        ) : null}
        {actions.cancel && loan.invite ? (
          <Button
            label={strings.loan.shareAgain}
            variant="secondary"
            onPress={() =>
              loan.invite && router.push(inviteShareParams(loan.invite, loan.book.title))
            }
          />
        ) : null}
        {actions.cancel ? (
          <Button
            label={strings.loan.cancel}
            variant="danger"
            loading={act.isPending}
            onPress={() =>
              Alert.alert(
                strings.loan.cancelTitle,
                loan.invite ? strings.loan.cancelMessage : undefined,
                [
                  { text: strings.loan.keep, style: 'cancel' },
                  {
                    text: strings.loan.cancel,
                    style: 'destructive',
                    onPress: () => act.mutate({ kind: 'cancel', loanId: loan.id }),
                  },
                ],
              )
            }
          />
        ) : null}
      </View>
    </View>
  );
}

/**
 * Friends' requests to borrow a copy of mine (several may wait on one copy). Accepting lends it
 * (with an optional due date, in a sheet); the other requests are then declined by the backend.
 */
export function CopyRequests({ copyId }: { copyId: string }) {
  const colors = useColors();
  const loans = useMyLoans();
  const answer = useAnswerBorrowRequest();
  const requests = (loans.data?.lent ?? []).filter(
    (loan) => loan.copy_id === copyId && isOpenRequest(loan),
  );
  if (requests.length === 0) return null;
  return (
    <View style={styles.state}>
      {requests.map((loan) => (
        <View key={loan.id} style={styles.state}>
          <Text style={[typography.body, { color: colors.text }]}>
            {strings.loans.requestFrom(loan.borrower_name ?? strings.loan.someone)}
          </Text>
          {loan.note ? (
            <Text style={[typography.meta, { color: colors.textMuted }]}>
              {strings.join.note(loan.note)}
            </Text>
          ) : null}
          <View style={styles.buttons}>
            <Button
              label={strings.loan.accept}
              onPress={() =>
                router.push({
                  pathname: '/accept-request',
                  params: {
                    loanId: loan.id,
                    copyId,
                    name: loan.borrower_name ?? '',
                    title: loan.book.title,
                  },
                })
              }
            />
            <Button
              label={strings.loan.decline}
              variant="secondary"
              loading={answer.isPending && answer.variables?.loanId === loan.id}
              onPress={() => answer.mutate({ loanId: loan.id, accept: false, copyId })}
            />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Accept / decline a proposal sent to me (Prêts tab and the borrowed copy sheet). */
export function useRespondToLoan() {
  return useMutation({
    mutationFn: ({ loanId, accept }: { loanId: string; accept: boolean }) =>
      respondToLoan(loanId, accept),
    onSettled: () => afterLoanWrite(),
    onError: (error) => Alert.alert(errorMessage(error)),
  });
}

/** "Provenance": the copy's history, from `copy_provenance`. */
export function ProvenanceTimeline({ copyId }: { copyId: string }) {
  const colors = useColors();
  const events = useQuery({
    queryKey: queryKeys.provenance(copyId),
    queryFn: ({ signal }) => fetchProvenance(copyId, signal),
    retry: false,
  });
  if (events.isPending) return null;
  if (events.isError) {
    return (
      <Text style={[typography.meta, { color: colors.textFaint }]}>
        {errorMessage(events.error)}
      </Text>
    );
  }
  const lines = provenanceLines(events.data, strings.provenance, formatDate);
  if (lines.length === 0) {
    return (
      <Text style={[typography.body, { color: colors.textFaint }]}>{strings.provenance.empty}</Text>
    );
  }
  return (
    <View accessibilityRole="list">
      {lines.map((line, index) => (
        <View key={line.id} style={styles.step} accessibilityRole="text">
          <View style={styles.rail}>
            <View style={[styles.dot, { backgroundColor: colors.accent }]} />
            {index < lines.length - 1 ? (
              <View style={[styles.line, { backgroundColor: colors.line }]} />
            ) : null}
          </View>
          <Text style={[typography.body, styles.stepText, { color: colors.text }]}>
            {line.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  state: {
    gap: spacing.xs,
  },
  buttons: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  flex: {
    flexGrow: 1,
  },
  step: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  rail: {
    width: 10,
    alignItems: 'center',
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 7,
  },
  line: {
    flex: 1,
    width: 2,
    marginTop: 2,
  },
  stepText: {
    flex: 1,
    paddingBottom: spacing.md,
  },
});
