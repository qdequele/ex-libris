import { useEffect } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { BouquinLoader } from '@/components/bouquin';
import { Button } from '@/components/button';
import { useMyContext } from '@/hooks/use-my-context';
import { errorMessage } from '@/lib/error-message';
import { useSession } from '@/providers/session';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

/** Shown under the splash while the session and the account load, and when that fails. */
export default function LoadingScreen() {
  const colors = useColors();
  const { status, signOut } = useSession();
  const context = useMyContext(status === 'signed-in');

  // The account was deleted (for example a local database reset): back to the sign-in screen.
  const orphan = context.isSuccess && context.data.profile === null;
  useEffect(() => {
    if (orphan) void signOut();
  }, [orphan, signOut]);

  const failed = context.isError || (context.isSuccess && context.data.households.length === 0);

  return (
    <View style={[styles.screen, { backgroundColor: colors.bg }]}>
      {failed ? (
        <>
          <Text style={[typography.message, styles.centered, { color: colors.danger }]}>
            {strings.boot.error}
          </Text>
          {context.isError ? (
            <Text style={[typography.body, styles.centered, { color: colors.textMuted }]}>
              {errorMessage(context.error)}
            </Text>
          ) : null}
          <Button
            label={strings.common.retry}
            onPress={() => void context.refetch()}
            loading={context.isFetching}
          />
          <Button label={strings.boot.signOut} variant="plain" onPress={() => void signOut()} />
        </>
      ) : (
        <>
          <BouquinLoader width={56} />
          <Text style={[typography.message, { color: colors.textMuted }]}>
            {strings.boot.loading}
          </Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.lg,
    padding: spacing.xxl,
  },
  centered: {
    textAlign: 'center',
  },
});
