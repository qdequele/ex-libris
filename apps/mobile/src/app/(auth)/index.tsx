import * as AppleAuthentication from 'expo-apple-authentication';
import { router } from 'expo-router';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { Bouquin } from '@/components/bouquin';
import { Button } from '@/components/button';
import { FormScreen } from '@/components/form-screen';
import { ScreenTitle } from '@/components/screen-title';
import { TextField } from '@/components/text-field';
import { authErrorMessage } from '@/lib/auth-errors';
import { rememberAppleName } from '@/lib/apple-name';
import { pendingInvite } from '@/lib/pending-invite';
import { supabase } from '@/lib/supabase';
import { isPlausibleEmail } from '@/lib/validation';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

export default function SignInScreen() {
  const colors = useColors();
  const invite = useSyncExternalStore(pendingInvite.subscribe, pendingInvite.get);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    void AppleAuthentication.isAvailableAsync()
      .then(setAppleAvailable)
      .catch(() => setAppleAvailable(false));
  }, []);

  async function sendCode() {
    const address = email.trim().toLowerCase();
    if (!isPlausibleEmail(address)) {
      setError(strings.auth.emailInvalid);
      return;
    }
    setError(null);
    setSending(true);
    const { error: otpError } = await supabase.auth.signInWithOtp({
      email: address,
      options: { shouldCreateUser: true },
    });
    setSending(false);
    if (otpError) {
      setError(authErrorMessage(otpError, 'request'));
      return;
    }
    router.push({ pathname: '/verify', params: { email: address } });
  }

  async function signInWithApple() {
    setError(null);
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken) throw new Error('Apple returned no identity token');
      // Apple gives the name only on the very first sign-in: keep it for the onboarding.
      rememberAppleName(credential.fullName?.givenName ?? null);
      const { error: idTokenError } = await supabase.auth.signInWithIdToken({
        provider: 'apple',
        token: credential.identityToken,
      });
      if (idTokenError) throw idTokenError;
    } catch (caught) {
      const code = (caught as { code?: unknown } | null)?.code;
      if (code === 'ERR_REQUEST_CANCELED') return;
      console.warn('Sign in with Apple failed', caught);
      setError(strings.auth.appleError);
    }
  }

  return (
    <FormScreen padTop>
      <View style={styles.hero}>
        <Bouquin size={150} />
        <ScreenTitle kicker={strings.auth.kicker} title={strings.auth.title} />
        <Text style={[typography.message, { color: colors.textMuted }]}>
          {strings.auth.tagline}
        </Text>
        {invite ? (
          <Text style={[typography.body, { color: colors.accent }]}>
            {strings.join.pendingAfterSignIn}
          </Text>
        ) : null}
      </View>

      <TextField
        label={strings.auth.emailLabel}
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          if (error) setError(null);
        }}
        placeholder={strings.auth.emailPlaceholder}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        keyboardType="email-address"
        textContentType="emailAddress"
        returnKeyType="send"
        onSubmitEditing={() => void sendCode()}
        error={error}
      />
      <Button
        label={sending ? strings.auth.sending : strings.auth.sendCode}
        onPress={() => void sendCode()}
        loading={sending}
      />

      {appleAvailable ? (
        <>
          <View style={styles.separator}>
            <View style={[styles.rule, { backgroundColor: colors.line }]} />
            <Text style={[typography.meta, { color: colors.textFaint }]}>{strings.auth.or}</Text>
            <View style={[styles.rule, { backgroundColor: colors.line }]} />
          </View>
          <AppleAuthentication.AppleAuthenticationButton
            buttonType={AppleAuthentication.AppleAuthenticationButtonType.SIGN_IN}
            buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.BLACK}
            cornerRadius={radius.md}
            style={styles.apple}
            onPress={() => void signInWithApple()}
          />
        </>
      ) : null}
    </FormScreen>
  );
}

const styles = StyleSheet.create({
  hero: {
    gap: spacing.md,
    paddingTop: spacing.xxl,
    paddingBottom: spacing.lg,
  },
  separator: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  rule: {
    flex: 1,
    height: hairline,
  },
  apple: {
    height: 48,
  },
});
