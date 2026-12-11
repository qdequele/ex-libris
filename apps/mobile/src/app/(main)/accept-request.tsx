import DateTimePicker from '@react-native-community/datetimepicker';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Alert, StyleSheet, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { useAnswerBorrowRequest } from '@/hooks/use-social';
import { todayIso } from '@/lib/loan-state';
import { formatDate, strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/** A friend's borrow request: accept with an optional due date, or decline. */
export default function AcceptRequestSheet() {
  const colors = useColors();
  const params = useLocalSearchParams<{
    loanId: string;
    copyId?: string;
    name?: string;
    title?: string;
  }>();
  const [due, setDue] = useState<Date | null>(null);
  const [picking, setPicking] = useState(false);
  const answer = useAnswerBorrowRequest();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);

  const respond = (accept: boolean) =>
    answer.mutate(
      {
        loanId: params.loanId,
        accept,
        dueDate: accept && due ? todayIso(due) : null,
        copyId: params.copyId,
      },
      {
        onSuccess: (loan) => {
          router.back();
          if (accept) {
            Alert.alert(
              strings.lend.lentTo(loan.borrower_name ?? params.name ?? strings.loan.someone),
            );
          }
        },
      },
    );

  return (
    <Sheet
      title={strings.borrowRequest.acceptTitle}
      hint={strings.borrowRequest.acceptHint(
        params.name ?? strings.loan.someone,
        params.title ?? '',
      )}
      scroll
    >
      <View style={styles.group}>
        <Text style={[typography.label, { color: colors.textMuted }]}>
          {strings.borrowRequest.dueLabel}
        </Text>
        <View style={styles.row}>
          <Text
            style={[typography.body, styles.flex, { color: due ? colors.text : colors.textFaint }]}
          >
            {due ? formatDate(todayIso(due)) : strings.borrowRequest.noDue}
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
      <View style={styles.actions}>
        <Button
          label={strings.borrowRequest.accept}
          loading={answer.isPending && answer.variables?.accept === true}
          onPress={() => respond(true)}
        />
        <Button
          label={strings.borrowRequest.decline}
          variant="secondary"
          loading={answer.isPending && answer.variables?.accept === false}
          onPress={() => respond(false)}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  group: {
    gap: spacing.xs,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  flex: {
    flex: 1,
  },
  actions: {
    gap: spacing.sm,
  },
});
