import { useMutation } from '@tanstack/react-query';
import { router } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { afterLoanWrite, useMyLoans } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import { allLoans, returnLoan } from '@/lib/loans';
import { loanActions } from '@/lib/loan-state';
import { strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Button } from './button';
import { loanStateLines, useRespondToLoan } from './copy-loan';
import { StateMessage } from './state-message';

/** Who lent it, for the confirmation. */
function lenderOf(loan: { lender_name: string | null }): string {
  return loan.lender_name ?? strings.notifications.yourFriend;
}

/** A copy lent to me: what it is, who lent it, until when. Not editable: it is not mine. */
export function BorrowedCopy({ loanId }: { loanId: string }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const loans = useMyLoans();
  const respond = useRespondToLoan();
  const giveBack = useMutation({
    mutationFn: (id: string) => returnLoan(id),
    onSuccess: () => router.back(),
    onSettled: () => afterLoanWrite(),
    onError: (error) => Alert.alert(errorMessage(error)),
  });

  if (loans.isPending) return <StateMessage message={strings.common.loading} loading />;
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
  const loan = allLoans(loans.data).find((item) => item.id === loanId);
  if (!loan) return <StateMessage message={strings.copy.notFound} />;
  const actions = loanActions(loan, 'borrower');

  return (
    <ScrollView
      style={{ backgroundColor: colors.paper }}
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
    >
      <View style={styles.identity}>
        <BookCover uri={loan.book.cover_url} title={loan.book.title} width={132} />
        <Text
          style={[typography.heading, styles.centered, { color: colors.ink }]}
          accessibilityRole="header"
        >
          {loan.book.title}
        </Text>
        <Text style={[typography.subtitle, styles.centered, { color: colors.inkMuted }]}>
          {loan.book.authors.length > 0 ? loan.book.authors.join(', ') : strings.book.unknownAuthor}
        </Text>
      </View>
      <View style={[styles.section, { borderTopColor: colors.rule }]}>
        <Text style={[typography.kicker, { color: colors.wood }]} accessibilityRole="header">
          {strings.loan.section}
        </Text>
        {loanStateLines(loan).map((line, index) => (
          <Text
            key={line}
            style={[
              index === 0 ? typography.body : typography.meta,
              { color: index === 0 ? colors.ink : colors.inkMuted },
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
        <Text style={[typography.meta, { color: colors.inkFaint }]}>{strings.loan.readOnly}</Text>
      </View>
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
