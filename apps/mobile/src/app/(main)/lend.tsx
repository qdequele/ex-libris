import type { LoanType } from '@exlibris/shared';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useMutation } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { ChoiceList } from '@/components/choice-list';
import { Sheet } from '@/components/sheet';
import { TextField } from '@/components/text-field';
import { afterLoanWrite, useFriends } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import { inviteShareParams } from '@/lib/invite-route';
import { todayIso } from '@/lib/loan-state';
import { lendCopy } from '@/lib/loans';
import { ensurePushRegistration } from '@/lib/push';
import { cleanName } from '@/lib/validation';
import { formatDate, strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

const INVITE = '__invite__';

/** Prêter / Donner a copy: to a friend, to a name, or through an invitation link. */
export default function LendSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<{ copyId: string; type: LoanType; title?: string }>();
  const type: LoanType = params.type === 'gift' ? 'gift' : 'loan';
  const friends = useFriends();
  const [recipient, setRecipient] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [due, setDue] = useState<Date | null>(null);
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState('');
  const [submitted, setSubmitted] = useState(false);

  const typedName = cleanName(name);
  const friend = (friends.data ?? []).find((f) => f.user_id === recipient) ?? null;
  const chosen = friend !== null || recipient === INVITE || typedName !== null;

  const lend = useMutation({
    mutationFn: () =>
      lendCopy({
        copyId: params.copyId,
        type,
        toUserId: friend?.user_id,
        toName: friend || recipient === INVITE ? undefined : (typedName ?? undefined),
        dueDate: due ? todayIso(due) : undefined,
        note: note.trim() || undefined,
      }),
    onSuccess: async (result) => {
      void ensurePushRegistration();
      await afterLoanWrite(params.copyId);
      if (result.invite) {
        router.replace(inviteShareParams(result.invite, result.loan.book.title));
        return;
      }
      const who = result.loan.borrower_name ?? strings.loan.someone;
      router.back();
      Alert.alert(
        result.loan.status === 'pending'
          ? strings.lend.proposed(who)
          : type === 'gift'
            ? strings.lend.givenTo(who)
            : strings.lend.lentTo(who),
      );
    },
  });

  function submit() {
    setSubmitted(true);
    if (chosen) lend.mutate();
  }

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);

  const choices = [
    ...(friends.data ?? []).map((f) => ({ value: f.user_id, label: f.display_name })),
    { value: INVITE, label: strings.lend.inviteLink, description: strings.lend.inviteLinkHint },
  ];

  return (
    <Sheet
      title={type === 'gift' ? strings.lend.giftTitle : strings.lend.loanTitle}
      hint={params.title}
      scroll
    >
      <View style={styles.group}>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>{strings.lend.to}</Text>
        {friends.data && friends.data.length === 0 ? (
          <Text style={[typography.meta, { color: colors.textMuted }]}>
            {strings.lend.noFriend}
          </Text>
        ) : null}
        <ChoiceList
          choices={choices}
          selected={recipient}
          onSelect={(value) => {
            setRecipient(value === recipient ? null : value);
            setName('');
          }}
        />
        <TextField
          label={strings.lend.nameLabel}
          hint={type === 'gift' ? strings.lend.giftNameHint : strings.lend.nameHint}
          value={name}
          onChangeText={(text) => {
            setName(text);
            if (text.trim() !== '') setRecipient(null);
          }}
          placeholder={strings.lend.namePlaceholder}
          maxLength={100}
          autoCapitalize="words"
          returnKeyType="done"
        />
      </View>

      {type === 'loan' ? (
        <View style={styles.group}>
          <Text style={[typography.label, { color: colors.textMuted }]}>
            {strings.lend.dueLabel}
          </Text>
          <View style={styles.row}>
            <Text
              style={[
                typography.body,
                styles.flex,
                { color: due ? colors.text : colors.textFaint },
              ]}
            >
              {due ? formatDate(todayIso(due)) : strings.lend.dueNone}
            </Text>
            {due ? (
              <Button
                label={strings.lend.dueClear}
                variant="plain"
                onPress={() => {
                  setDue(null);
                  setPicking(false);
                }}
              />
            ) : (
              <Button
                label={strings.lend.dueSet}
                variant="plain"
                onPress={() => {
                  // The inline calendar highlights tomorrow: make it the chosen date too.
                  setDue(tomorrow);
                  setPicking(true);
                }}
              />
            )}
          </View>
          {picking ? (
            <DateTimePicker
              value={due ?? tomorrow}
              mode="date"
              display="inline"
              minimumDate={tomorrow}
              locale="fr-FR"
              accentColor={colors.accent}
              onChange={(event, date) => {
                if (event.type === 'set' && date) setDue(date);
                if (event.type !== 'set') setPicking(false);
              }}
            />
          ) : null}
        </View>
      ) : (
        <View style={[styles.warning, { borderColor: colors.danger }]}>
          <Text style={[typography.body, { color: colors.text }]}>{strings.lend.giftWarning}</Text>
        </View>
      )}

      <TextField
        label={strings.lend.noteLabel}
        value={note}
        onChangeText={setNote}
        placeholder={type === 'loan' ? strings.lend.notePlaceholder : undefined}
        maxLength={500}
        multiline
      />

      {submitted && !chosen ? (
        <Text style={[typography.meta, { color: colors.danger }]}>
          {strings.lend.chooseRecipient}
        </Text>
      ) : null}
      {lend.isError ? (
        <Text style={[typography.meta, { color: colors.danger }]} accessibilityLiveRegion="polite">
          {errorMessage(lend.error)}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Button
          label={type === 'gift' ? strings.lend.submitGift : strings.lend.submitLoan}
          loading={lend.isPending}
          onPress={submit}
        />
        <Button label={strings.common.cancel} variant="plain" onPress={() => router.back()} />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: spacing.sm,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  flex: {
    flex: 1,
  },
  warning: {
    padding: spacing.md,
    borderWidth: hairline * 2,
    borderRadius: radius.md,
  },
  actions: {
    gap: spacing.sm,
  },
});
