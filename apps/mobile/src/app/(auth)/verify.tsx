import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/button';
import { FormScreen } from '@/components/form-screen';
import { ScreenTitle } from '@/components/screen-title';
import { TextField } from '@/components/text-field';
import { authErrorMessage } from '@/lib/auth-errors';
import { supabase } from '@/lib/supabase';
import { sanitizeOtp } from '@/lib/validation';
import { strings } from '@/strings';
import { spacing } from '@/theme';

const CODE_LENGTH = 6;

export default function VerifyScreen() {
  const { email = '' } = useLocalSearchParams<{ email: string }>();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);

  async function verify(token: string) {
    if (token.length !== CODE_LENGTH || verifying) return;
    setError(null);
    setNotice(null);
    setVerifying(true);
    const { error: verifyError } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
    setVerifying(false);
    // On success the session changes and the navigator leaves the signed-out screens.
    if (verifyError) {
      setError(authErrorMessage(verifyError, 'verify'));
      setCode('');
    }
  }

  async function resend() {
    setError(null);
    setNotice(null);
    setResending(true);
    const { error: otpError } = await supabase.auth.signInWithOtp({ email });
    setResending(false);
    if (otpError) setError(authErrorMessage(otpError, 'request'));
    else setNotice(strings.auth.resent);
  }

  return (
    <FormScreen padTop>
      <View style={styles.hero}>
        <ScreenTitle
          kicker={strings.auth.codeKicker}
          title={strings.auth.codeTitle}
          intro={strings.auth.codeSentTo(email)}
        />
      </View>
      <TextField
        label={strings.auth.codeLabel}
        value={code}
        onChangeText={(value) => {
          const next = sanitizeOtp(value, CODE_LENGTH);
          setCode(next);
          if (error) setError(null);
          if (next.length === CODE_LENGTH) void verify(next);
        }}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        autoFocus
        maxLength={CODE_LENGTH}
        error={error}
        hint={notice ?? undefined}
      />
      <Button
        label={verifying ? strings.auth.verifying : strings.auth.verify}
        onPress={() => void verify(code)}
        loading={verifying}
        disabled={code.length !== CODE_LENGTH}
      />
      <View style={styles.links}>
        <Button
          label={strings.auth.resend}
          variant="plain"
          onPress={() => void resend()}
          loading={resending}
        />
        <Button label={strings.auth.changeEmail} variant="plain" onPress={() => router.back()} />
      </View>
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  hero: {
    paddingTop: spacing.xxl,
    paddingBottom: spacing.lg,
  },
  links: {
    alignItems: 'center',
  },
});
