import { router, Stack, useCanGoBack } from 'expo-router';

import { strings } from '@/strings';

import { IconButton } from './icon-button';

/**
 * A shown header with a back button that is always there: when the screen was opened with nothing
 * below it (a notification, a deep link), it goes back to the library or Mes prêts instead.
 */
export function BackHeader({
  title = '',
  fallback,
}: {
  title?: string;
  fallback: '/library' | '/loans';
}) {
  const canGoBack = useCanGoBack();
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        title,
        headerLeft: canGoBack
          ? undefined
          : () => (
              <IconButton
                icon="chevron.left"
                accessibilityLabel={strings.common.back}
                onPress={() => router.navigate(fallback)}
              />
            ),
      }}
    />
  );
}
