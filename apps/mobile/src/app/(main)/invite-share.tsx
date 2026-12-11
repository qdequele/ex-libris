import { formatInviteCode, inviteLink, type InviteType } from '@exlibris/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { Share, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { ensurePushRegistration } from '@/lib/push';
import { useHousehold } from '@/providers/household';
import { formatDate, strings } from '@/strings';
import { fonts, radius, spacing, typography, useColors } from '@/theme';

type Params = {
  token: string;
  code: string;
  expiresAt: string;
  type: InviteType;
  /** Book title (loan / gift). */
  bookTitle?: string;
};

/** A fresh invitation: its code in large, and the share sheet with a short message. */
export default function InviteShareSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<Params>();
  const { profile, household } = useHousehold();
  const code = formatInviteCode(params.code ?? '');
  const link = inviteLink(params.token ?? '');
  const name = profile.display_name;

  useEffect(() => {
    // The first invitation is a good moment to ask for notifications (silent on failure).
    void ensurePushRegistration();
  }, []);

  const title =
    params.type === 'loan'
      ? strings.invite.loanTitle
      : params.type === 'gift'
        ? strings.invite.giftTitle
        : params.type === 'friend'
          ? strings.invite.friendTitle
          : strings.invite.householdTitle;

  function message(): string {
    const book = params.bookTitle ?? '';
    switch (params.type) {
      case 'loan':
        return strings.invite.shareLoan(name, book, code, link);
      case 'gift':
        return strings.invite.shareGift(name, book, code, link);
      case 'friend':
        return strings.invite.shareFriend(name, code, link);
      default:
        return strings.invite.shareHousehold(name, household.name, code, link);
    }
  }

  return (
    <Sheet title={title} hint={strings.invite.codeHint}>
      <View
        style={[styles.code, { backgroundColor: colors.inset }]}
        accessible
        accessibilityLabel={`${strings.invite.codeLabel} : ${code.split('').join(' ')}`}
      >
        <Text style={[typography.kicker, { color: colors.textMuted }]}>
          {strings.invite.codeLabel}
        </Text>
        <Text style={[styles.codeText, { color: colors.text }]} selectable>
          {code}
        </Text>
        {params.expiresAt ? (
          <Text style={[typography.meta, { color: colors.textFaint }]}>
            {strings.invite.expires(formatDate(params.expiresAt))}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button
          label={strings.invite.share}
          icon="square.and.arrow.up"
          onPress={() => void Share.share({ message: message() })}
        />
        <Button label={strings.invite.done} variant="plain" onPress={() => router.back()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  code: {
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: spacing.xl,
    borderRadius: radius.md,
  },
  codeText: {
    fontFamily: fonts.display,
    fontSize: 34,
    letterSpacing: 3,
    fontVariant: ['tabular-nums'],
  },
  actions: {
    gap: spacing.sm,
  },
});
