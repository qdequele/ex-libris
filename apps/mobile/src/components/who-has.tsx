import type { FriendWithWork } from '@exlibris/shared';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { useBorrowRequest, useFriendsWithWork } from '@/hooks/use-social';
import { errorMessage } from '@/lib/error-message';
import { friendCopyState, type FriendCopyState } from '@/lib/social-state';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

import { Button } from './button';

/** "Qui parmi mes amis l'a ?": the copies of the work in my friends' visible libraries. */
export function WhoHasSection({ workKey }: { workKey: string }) {
  const colors = useColors();
  const copies = useFriendsWithWork(workKey);
  if (copies.isPending) return null;
  if (copies.isError) {
    return (
      <Text style={[typography.meta, { color: colors.textFaint }]}>
        {strings.whoHas.loadError} {errorMessage(copies.error)}
      </Text>
    );
  }
  if (copies.data.length === 0) {
    return (
      <Text style={[typography.body, { color: colors.textFaint }]}>{strings.whoHas.none}</Text>
    );
  }
  return (
    <View>
      {copies.data.map((copy, index) => (
        <View
          key={copy.copy_id}
          style={[
            styles.row,
            { borderTopColor: colors.line, borderTopWidth: index ? hairline : 0 },
          ]}
        >
          <View style={styles.text}>
            <Text style={[typography.body, { color: colors.text }]}>{copy.library_name}</Text>
            {copy.friends.length > 0 ? (
              <Text style={[typography.meta, { color: colors.textFaint }]}>
                {strings.whoHas.friendsIn(copy.friends.map((f) => f.display_name).join(', '))}
              </Text>
            ) : null}
            <AvailabilityBadge available={copy.availability === 'available'} />
          </View>
          <FriendCopyActions copy={copy} compact />
        </View>
      ))}
    </View>
  );
}

/** "Disponible" / "Prêté". */
export function AvailabilityBadge({ available }: { available: boolean }) {
  const colors = useColors();
  return (
    <View style={[styles.badge, { backgroundColor: available ? colors.accentWash : colors.inset }]}>
      <Text style={[typography.label, { color: available ? colors.accent : colors.textMuted }]}>
        {available ? strings.friendLibrary.available : strings.friendLibrary.lent}
      </Text>
    </View>
  );
}

const STATE_LINES: Record<Exclude<FriendCopyState, 'requestable'>, string> = {
  requested: strings.friendBook.requested,
  offered: strings.friendBook.offered,
  borrowing: strings.friendBook.borrowing,
  lent: strings.friendBook.lent,
  unavailable: strings.friendBook.unavailable,
};

/** Ask for a friend's copy, or the state of my request (with cancel while it waits). */
export function FriendCopyActions({
  copy,
  compact = false,
}: {
  copy: Pick<
    FriendWithWork,
    'copy_id' | 'library_name' | 'availability' | 'can_request' | 'my_request'
  >;
  compact?: boolean;
}) {
  const colors = useColors();
  const borrow = useBorrowRequest();
  const state = friendCopyState(copy);
  const busy = borrow.isPending;

  if (state === 'requestable') {
    return (
      <View style={compact ? undefined : styles.block}>
        <Button
          label={compact ? strings.whoHas.request : strings.friendBook.request}
          icon={compact ? undefined : 'tray.and.arrow.down'}
          loading={busy}
          onPress={() =>
            borrow.mutate(
              { kind: 'request', copyId: copy.copy_id },
              { onSuccess: () => Alert.alert(strings.friendBook.sent(copy.library_name)) },
            )
          }
        />
        {compact ? null : (
          <Text style={[typography.meta, { color: colors.textFaint }]}>
            {strings.friendBook.requestHint}
          </Text>
        )}
      </View>
    );
  }

  const request = copy.my_request;
  return (
    <View style={compact ? styles.compactState : styles.block}>
      <Text
        style={[
          typography.meta,
          { color: state === 'requested' ? colors.accent : colors.textMuted },
        ]}
      >
        {STATE_LINES[state]}
      </Text>
      {state === 'requested' && request ? (
        <Button
          label={strings.friendBook.cancel}
          variant="plain"
          loading={busy}
          onPress={() =>
            Alert.alert(strings.borrowRequest.cancelTitle, undefined, [
              { text: strings.borrowRequest.keep, style: 'cancel' },
              {
                text: strings.borrowRequest.cancel,
                style: 'destructive',
                onPress: () =>
                  borrow.mutate({ kind: 'cancel', loanId: request.loan_id, copyId: copy.copy_id }),
              },
            ])
          }
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: spacing.md,
  },
  text: {
    flex: 1,
    gap: 2,
    alignItems: 'flex-start',
  },
  badge: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 1,
    borderRadius: radius.sm,
  },
  block: {
    gap: spacing.xs,
  },
  compactState: {
    alignItems: 'flex-end',
    maxWidth: 160,
  },
});
