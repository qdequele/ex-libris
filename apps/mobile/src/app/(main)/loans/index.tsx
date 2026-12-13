import type { Loan } from '@exlibris/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { BookCover } from '@/components/book-cover';
import { Button } from '@/components/button';
import { Chip } from '@/components/chip';
import { useRespondToLoan } from '@/components/copy-loan';
import { IconButton } from '@/components/icon-button';
import { StateMessage } from '@/components/state-message';
import { useMyLoans } from '@/hooks/use-phase3';
import { useAnswerBorrowRequest, useBorrowRequest, useFriendRequests } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { allLoans } from '@/lib/loans';
import { daysLate, LOAN_SEGMENTS, roleOf, segmentLoans, type LoanSegment } from '@/lib/loan-state';
import { formatDate, strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/** "Mes prêts", opened from Profil and from notifications: what I lent, what I borrowed, what is late; proposals to answer; history. */
export default function LoansScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ segment?: LoanSegment }>();
  const requested =
    params.segment && (LOAN_SEGMENTS as readonly string[]).includes(params.segment)
      ? params.segment
      : null;
  // A segment asked by a link (a notification) wins until the person picks another one.
  const [picked, setPicked] = useState<{ segment: LoanSegment; for: LoanSegment | null }>({
    segment: 'lent',
    for: null,
  });
  const segment = requested && picked.for !== requested ? requested : picked.segment;
  const setSegment = (value: LoanSegment) => setPicked({ segment: value, for: requested });
  const loans = useMyLoans();
  const respond = useRespondToLoan();
  const answer = useAnswerBorrowRequest();
  const borrow = useBorrowRequest();
  const friendRequests = useFriendRequests();

  const header = (
    <View style={styles.headRow}>
      <View style={styles.head}>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>{strings.loans.kicker}</Text>
        <Text style={[typography.display, { color: colors.text }]} accessibilityRole="header">
          {strings.loans.title}
        </Text>
      </View>
      <IconButton
        icon="person.2"
        accessibilityLabel={strings.friends.title}
        badge={friendRequests.data?.incoming.length ?? 0}
        onPress={() => router.push('/friends')}
      />
    </View>
  );

  if (loans.isPending || loans.isError) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.bg }]}>
        <View style={styles.padded}>{header}</View>
        {loans.isPending ? (
          <StateMessage message={strings.common.loading} loading />
        ) : (
          <StateMessage
            tone="error"
            message={strings.loans.loadError}
            hint={errorMessage(loans.error)}
            onRetry={() => void loans.refetch()}
          />
        )}
      </View>
    );
  }

  const lists = segmentLoans(allLoans(loans.data));
  const current = lists[segment];
  const empty = {
    lent: strings.loans.emptyLent,
    borrowed: strings.loans.emptyBorrowed,
    overdue: strings.loans.emptyOverdue,
  }[segment];

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentContainerStyle={[
        styles.padded,
        styles.content,
        { paddingTop: spacing.sm, paddingBottom: insets.bottom + spacing.xxl * 2 },
      ]}
      refreshControl={
        <RefreshControl
          refreshing={loans.isRefetching}
          onRefresh={() => void loans.refetch()}
          tintColor={colors.textFaint}
        />
      }
    >
      {header}

      {lists.toAnswer.length > 0 ? (
        <Section title={strings.loans.toAnswer}>
          {lists.toAnswer.map((loan) =>
            loan.status === 'requested' ? (
              // A friend asks to borrow a book of my library.
              <LoanRow key={loan.id} loan={loan}>
                <View style={styles.answer}>
                  <Button
                    label={strings.loan.accept}
                    onPress={() =>
                      router.push({
                        pathname: '/accept-request',
                        params: {
                          loanId: loan.id,
                          copyId: loan.copy_id,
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
                    onPress={() =>
                      answer.mutate({ loanId: loan.id, accept: false, copyId: loan.copy_id })
                    }
                  />
                </View>
              </LoanRow>
            ) : (
              <LoanRow key={loan.id} loan={loan}>
                <View style={styles.answer}>
                  <Button
                    label={strings.loan.accept}
                    loading={
                      respond.isPending &&
                      respond.variables?.loanId === loan.id &&
                      respond.variables.accept
                    }
                    onPress={() => respond.mutate({ loanId: loan.id, accept: true })}
                  />
                  <Button
                    label={strings.loan.decline}
                    variant="secondary"
                    loading={
                      respond.isPending &&
                      respond.variables?.loanId === loan.id &&
                      !respond.variables.accept
                    }
                    onPress={() => respond.mutate({ loanId: loan.id, accept: false })}
                  />
                </View>
              </LoanRow>
            ),
          )}
        </Section>
      ) : null}

      <View style={styles.segments} accessibilityRole="tablist">
        {LOAN_SEGMENTS.map((value) => (
          <Chip
            key={value}
            label={`${strings.loans.segments[value]}${lists[value].length > 0 ? ` · ${lists[value].length}` : ''}`}
            selected={segment === value}
            onPress={() => setSegment(value)}
          />
        ))}
      </View>

      {current.length === 0 ? (
        <View style={styles.empty}>
          <Text style={[typography.body, { color: colors.textMuted }]}>{empty}</Text>
          {segment === 'lent' ? (
            <Text style={[typography.meta, { color: colors.textFaint }]}>
              {strings.loans.emptyHint}
            </Text>
          ) : null}
        </View>
      ) : (
        <View>
          {current.map((loan) =>
            loan.status === 'requested' ? (
              // My own request: not lent yet, nothing to open; it can be withdrawn.
              <LoanRow key={loan.id} loan={loan}>
                <Button
                  label={strings.borrowRequest.cancel}
                  variant="plain"
                  loading={
                    borrow.isPending &&
                    borrow.variables?.kind === 'cancel' &&
                    borrow.variables.loanId === loan.id
                  }
                  onPress={() =>
                    Alert.alert(strings.borrowRequest.cancelTitle, undefined, [
                      { text: strings.borrowRequest.keep, style: 'cancel' },
                      {
                        text: strings.borrowRequest.cancel,
                        style: 'destructive',
                        onPress: () => borrow.mutate({ kind: 'cancel', loanId: loan.id }),
                      },
                    ])
                  }
                />
              </LoanRow>
            ) : (
              <LoanRow key={loan.id} loan={loan} onPress={() => openLoan(loan)} />
            ),
          )}
        </View>
      )}

      {lists.history.length > 0 ? (
        <Section title={strings.loans.history}>
          {lists.history.map((loan) => (
            <LoanRow key={loan.id} loan={loan} />
          ))}
        </Section>
      ) : null}
    </ScrollView>
  );
}

/** Opens the copy inside the Mes prêts stack, so back returns to the list. */
function openLoan(loan: Loan) {
  router.push({
    pathname: '/loans/[copyId]',
    params:
      roleOf(loan) === 'lender'
        ? { copyId: loan.copy_id }
        : { copyId: loan.copy_id, loanId: loan.id },
  });
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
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

/** What a row says about a loan, from my side. */
export function loanRowLines(loan: Loan): { who: string; detail: string | null; late: boolean } {
  const lender = roleOf(loan) === 'lender';
  const other = lender
    ? (loan.borrower_name ?? strings.loan.someone)
    : (loan.lender_name ?? loan.from_household_name ?? strings.loan.someone);
  const late = daysLate(loan);
  if (loan.status === 'requested') {
    // A borrow request: a friend asks my library, or I asked a friend's.
    return lender
      ? {
          who: strings.loans.requestFrom(loan.borrower_name ?? strings.loan.someone),
          detail: loan.note ? strings.join.note(loan.note) : null,
          late: false,
        }
      : {
          who: strings.loans.requestTo(loan.from_household_name ?? strings.loan.someone),
          detail: strings.loans.requestSent,
          late: false,
        };
  }
  if (loan.status === 'pending') {
    if (!lender) {
      return {
        who:
          loan.type === 'gift'
            ? strings.loans.proposedGift(other)
            : strings.loans.proposedLoan(other),
        detail: loan.due_date ? strings.loan.due(formatDate(loan.due_date)) : null,
        late: false,
      };
    }
    return {
      who: loan.borrower_name ? strings.loans.to(other) : strings.loan.lentByInvite,
      detail: strings.loans.pending,
      late: false,
    };
  }
  const who = lender ? strings.loans.to(other) : strings.loans.from(other);
  switch (loan.status) {
    case 'active': {
      const since = loan.started_at ? ` ${strings.loans.since(formatDate(loan.started_at))}` : '';
      return {
        who: `${who}${since}`,
        detail: late
          ? strings.loan.overdue(late)
          : loan.due_date
            ? strings.loan.due(formatDate(loan.due_date))
            : null,
        late: late !== null,
      };
    }
    case 'returned':
      return {
        who,
        detail: strings.loans.status.returned(formatDate(loan.ended_at ?? loan.created_at)),
        late: false,
      };
    case 'completed':
      return {
        who,
        detail: strings.loans.status.completed(formatDate(loan.ended_at ?? loan.created_at)),
        late: false,
      };
    case 'cancelled':
      return { who, detail: strings.loans.status.cancelled, late: false };
    case 'declined':
      return { who, detail: strings.loans.status.declined, late: false };
    case 'expired':
      return { who, detail: strings.loans.status.expired, late: false };
    default:
      // A status newer than the app.
      return { who, detail: null, late: false };
  }
}

function LoanRow({
  loan,
  onPress,
  children,
}: {
  loan: Loan;
  onPress?: () => void;
  children?: React.ReactNode;
}) {
  const colors = useColors();
  const { who, detail, late } = loanRowLines(loan);
  const label = [loan.book.title, loan.type === 'gift' ? strings.loans.gift : null, who, detail]
    .filter(Boolean)
    .join(', ');
  return (
    <View style={[styles.rowWrap, { borderBottomColor: colors.line }]}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole={onPress ? 'button' : undefined}
        accessibilityLabel={label}
        style={({ pressed }) => [styles.row, { opacity: pressed ? 0.6 : 1 }]}
      >
        <BookCover
          uri={loan.book.cover_url}
          title={loan.book.title}
          authors={loan.book.authors}
          width={40}
        />
        <View style={styles.rowText}>
          <Text style={[typography.title, { color: colors.text }]} numberOfLines={2}>
            {loan.book.title}
          </Text>
          <Text style={[typography.body, { color: colors.textMuted }]} numberOfLines={2}>
            {loan.type === 'gift' ? `${strings.loans.gift} · ${who}` : who}
          </Text>
          {detail ? (
            <Text style={[typography.meta, { color: late ? colors.danger : colors.textFaint }]}>
              {detail}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
  },
  padded: {
    paddingHorizontal: spacing.xl,
  },
  content: {
    gap: spacing.xl,
  },
  headRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  head: {
    flex: 1,
    gap: 2,
  },
  segments: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  empty: {
    gap: spacing.xs,
  },
  section: {
    gap: spacing.sm,
    paddingTop: spacing.lg,
    borderTopWidth: hairline,
  },
  rowWrap: {
    gap: spacing.sm,
    paddingVertical: spacing.md,
    borderBottomWidth: hairline,
  },
  row: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  rowText: {
    flex: 1,
    gap: 2,
  },
  answer: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
});
