import { router, Stack, useCanGoBack } from 'expo-router';
import type { ReactNode } from 'react';

import { strings } from '@/strings';

import { IconButton } from './icon-button';

/**
 * A shown header with a back button that is always there: when the screen was opened with nothing
 * below it (a notification, a deep link), it goes back to the library or Mes prêts instead.
 */
export function BackHeader({
  title = '',
  fallback,
  right,
}: {
  title?: string;
  fallback: '/library' | '/loans';
  /** On the right of the bar: the screen's "more" button. */
  right?: ReactNode;
}) {
  const canGoBack = useCanGoBack();
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        title,
        headerRight: right ? () => right : undefined,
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
