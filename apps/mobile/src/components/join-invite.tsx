import { type AcceptInviteResult, type InvitePreview, rpcErrorMessage } from '@exlibris/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { afterLibrariesChanged, afterLoanWrite } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import { parseInviteInput } from '@/lib/invite-code';
import { acceptInvite, previewInvite } from '@/lib/invites';
import { queryKeys } from '@/lib/query-client';
import { formatDate, strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

import { BookCover } from './book-cover';
import { Button } from './button';
import { StateMessage } from './state-message';
import { TextField } from './text-field';

type Props = {
  /** A token from an invitation link: skips the code field. */
  initialToken?: string | null;
  /** Name of the active library, where a lent or given book goes. */
  activeLibraryName?: string | null;
  onDone: (result: AcceptInviteResult, preview: InvitePreview) => void;
  onCancel?: () => void;
};

/**
 * "J'ai un code d'invitation": type or paste a code or a link, see what it is, accept it. The
 * same flow for a library, a loan, a gift and a friend invitation.
 */
export function JoinInvite({ initialToken, activeLibraryName, onDone, onCancel }: Props) {
  const colors = useColors();
  const [input, setInput] = useState('');
  const [submitted, setSubmitted] = useState<string | null>(initialToken ?? null);
  const [inputError, setInputError] = useState<string | null>(null);

  const preview = useQuery({
    queryKey: queryKeys.invitePreview(submitted ?? ''),
    queryFn: ({ signal }) => previewInvite(submitted ?? '', signal),
    enabled: submitted !== null,
    retry: false,
    staleTime: 0,
  });

  const accept = useMutation({
    mutationFn: (tokenOrCode: string) => acceptInvite(tokenOrCode),
    onSuccess: async (result) => {
      if (result.type === 'household') await afterLibrariesChanged();
      else await afterLoanWrite();
      if (preview.data) onDone(result, preview.data);
    },
  });

  function look() {
    const parsed = parseInviteInput(input);
    if (!parsed) {
      setInputError(strings.join.invalid);
      return;
    }
    setInputError(null);
    setSubmitted(parsed);
  }

  if (submitted === null || (preview.isError && !initialToken && isRetryable(preview.error))) {
    return (
      <View style={styles.container}>
        <TextField
          label={strings.join.codeLabel}
          value={input}
          onChangeText={(text) => {
            setInput(text);
            setInputError(null);
          }}
          placeholder={strings.join.codePlaceholder}
          autoCapitalize="characters"
          autoCorrect={false}
          spellCheck={false}
          autoFocus
          returnKeyType="go"
          onSubmitEditing={look}
          error={inputError ?? (preview.isError ? errorMessage(preview.error) : null)}
        />
        <Button label={strings.join.look} onPress={look} disabled={input.trim() === ''} />
        {onCancel ? (
          <Button label={strings.common.cancel} variant="plain" onPress={onCancel} />
        ) : null}
      </View>
    );
  }

  if (preview.isPending) return <StateMessage message={strings.join.looking} loading />;
  if (preview.isError) {
    return (
      <StateMessage
        tone="error"
        message={errorMessage(preview.error)}
        onRetry={isRetryable(preview.error) ? undefined : () => void preview.refetch()}
        action={
          initialToken
            ? undefined
            : { label: strings.common.back, onPress: () => setSubmitted(null) }
        }
        secondaryAction={onCancel ? { label: strings.common.close, onPress: onCancel } : undefined}
      />
    );
  }

  const invite = preview.data;
  const blocked = blockingReason(invite);
  const { title, details } = describe(invite, activeLibraryName ?? null);

  return (
    <View style={styles.container}>
      {invite.loan ? (
        <View style={styles.book}>
          <BookCover
            uri={invite.loan.book.cover_url}
            title={invite.loan.book.title}
            authors={invite.loan.book.authors}
            width={96}
          />
        </View>
      ) : null}
      <Text style={[typography.title, { color: colors.text }]} accessibilityRole="header">
        {title}
      </Text>
      {details.map((line) => (
        <Text key={line} style={[typography.body, { color: colors.textMuted }]}>
          {line}
        </Text>
      ))}
      {blocked ? (
        <View style={[styles.notice, { borderColor: colors.line }]}>
          <Text style={[typography.body, { color: colors.textMuted }]}>{blocked}</Text>
        </View>
      ) : null}
      {accept.isError ? (
        <Text style={[typography.meta, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(accept.error)}
        </Text>
      ) : null}
      <View style={styles.actions}>
        {blocked ? null : (
          <Button
            label={invite.type === 'household' ? strings.join.acceptHousehold : strings.join.accept}
            loading={accept.isPending}
            onPress={() => accept.mutate(submitted)}
          />
        )}
        {onCancel ? (
          <Button
            label={blocked ? strings.common.close : strings.join.decline}
            variant="plain"
            disabled={accept.isPending}
            onPress={onCancel}
          />
        ) : null}
      </View>
    </View>
  );
}

/** A wrong code: let the person type it again rather than showing a dead end. */
function isRetryable(error: unknown): boolean {
  return rpcErrorMessage(error) === 'invite_not_found';
}

function blockingReason(invite: InvitePreview): string | null {
  if (invite.is_own) return strings.join.own;
  if (invite.accepted_by_me) return strings.join.alreadyAccepted;
  switch (invite.status) {
    case 'expired':
      return strings.join.expired;
    case 'revoked':
      return strings.join.revoked;
    case 'accepted':
      return strings.join.used;
    case 'pending':
      return null;
  }
}

function describe(invite: InvitePreview, activeLibrary: string | null) {
  const inviter = invite.inviter.display_name;
  const details: string[] = [];
  switch (invite.type) {
    case 'household':
      if (invite.household)
        details.push(strings.join.householdDetail(invite.household.members_count));
      return {
        title: strings.join.household(inviter, invite.household?.name ?? ''),
        details,
      };
    case 'loan':
    case 'gift': {
      const loan = invite.loan;
      const bookTitle = loan?.book.title ?? strings.notifications.aBook;
      if (loan?.type === 'gift' || invite.type === 'gift') details.push(strings.join.giftDetail);
      if (loan?.due_date) details.push(strings.join.loanDue(formatDate(loan.due_date)));
      if (loan?.note) details.push(strings.join.note(loan.note));
      if (activeLibrary) details.push(strings.join.into(activeLibrary));
      return {
        title:
          invite.type === 'gift'
            ? strings.join.gift(inviter, bookTitle)
            : strings.join.loan(inviter, bookTitle),
        details,
      };
    }
    case 'friend':
      return { title: strings.join.friend(inviter), details };
  }
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.lg,
  },
  book: {
    alignItems: 'center',
  },
  notice: {
    padding: spacing.md,
    borderWidth: hairline,
    borderRadius: radius.md,
  },
  actions: {
    gap: spacing.sm,
  },
});
