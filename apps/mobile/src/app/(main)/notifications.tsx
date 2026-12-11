import type { MyLoans } from '@exlibris/shared';
import { useMutation } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { IconButton } from '@/components/icon-button';
import { StateMessage } from '@/components/state-message';
import { useNotifications } from '@/hooks/use-phase3';
import { errorMessage } from '@/lib/error-message';
import { routeForNotification } from '@/lib/notification-routes';
import { notificationLine } from '@/lib/notification-text';
import { allLoans } from '@/lib/loans';
import { markNotificationsRead, type AppNotification } from '@/lib/notifications';
import { queryClient, queryKeys } from '@/lib/query-client';
import { formatDate, strings } from '@/strings';
import { hairline, spacing, typography, useColors } from '@/theme';

/** The bell: newest first; tapping one opens what it is about and marks it read. */
export default function NotificationsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const notifications = useNotifications();
  const items = notifications.data ?? [];
  const unread = items.filter((item) => item.read_at === null);

  const markRead = useMutation({
    mutationFn: (ids?: string[]) => markNotificationsRead(ids),
    onMutate: async (ids) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.notifications });
      const now = new Date().toISOString();
      queryClient.setQueryData<AppNotification[]>(queryKeys.notifications, (current) =>
        current?.map((item) =>
          !ids || ids.includes(item.id) ? { ...item, read_at: item.read_at ?? now } : item,
        ),
      );
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.notifications }),
  });

  function open(item: AppNotification) {
    if (item.read_at === null) markRead.mutate([item.id]);
    const loans = queryClient.getQueryData<MyLoans>(queryKeys.myLoans);
    const route = routeForNotification(item, (loanId) =>
      loans ? (allLoans(loans).find((loan) => loan.id === loanId)?.direction ?? null) : null,
    );
    // The target lives in a tab: this screen is left and the tab's stack gets its root below the
    // target (anchor), so the target has a back button and the tab bar stays usable.
    if (route) router.navigate(route, { withAnchor: true });
  }

  const header = (
    <Stack.Screen
      options={{
        headerShown: true,
        title: strings.notifications.title,
        headerRight:
          unread.length > 0
            ? () => (
                <IconButton
                  icon="checkmark.circle"
                  accessibilityLabel={strings.notifications.markAllRead}
                  onPress={() => markRead.mutate(undefined)}
                />
              )
            : undefined,
      }}
    />
  );

  if (notifications.isPending) {
    return (
      <>
        {header}
        <StateMessage message={strings.common.loading} loading />
      </>
    );
  }
  if (notifications.isError) {
    return (
      <>
        {header}
        <StateMessage
          tone="error"
          message={strings.notifications.loadError}
          hint={errorMessage(notifications.error)}
          onRetry={() => void notifications.refetch()}
        />
      </>
    );
  }

  return (
    <>
      {header}
      <FlatList
        style={{ backgroundColor: colors.bg }}
        contentInsetAdjustmentBehavior="automatic"
        data={items}
        keyExtractor={(item) => item.id}
        ListEmptyComponent={<StateMessage message={strings.notifications.empty} />}
        refreshControl={
          <RefreshControl
            refreshing={notifications.isRefetching}
            onRefresh={() => void notifications.refetch()}
            tintColor={colors.textFaint}
          />
        }
        contentContainerStyle={{ paddingBottom: insets.bottom + spacing.xxl }}
        renderItem={({ item }) => {
          const { title, body } = notificationLine(item.type, item.payload);
          const line = `${title}. ${body}`;
          const isUnread = item.read_at === null;
          return (
            <Pressable
              onPress={() => open(item)}
              accessibilityRole="button"
              accessibilityLabel={isUnread ? `${strings.notifications.unread}. ${line}` : line}
              style={({ pressed }) => [
                styles.row,
                {
                  borderBottomColor: colors.line,
                  backgroundColor: pressed ? colors.inset : undefined,
                },
              ]}
            >
              <View
                style={[styles.dot, { backgroundColor: isUnread ? colors.accent : 'transparent' }]}
              />
              <View style={styles.text}>
                <Text
                  style={[typography.label, { color: isUnread ? colors.text : colors.textMuted }]}
                >
                  {title}
                </Text>
                <Text
                  style={[typography.body, { color: isUnread ? colors.text : colors.textMuted }]}
                >
                  {body}
                </Text>
                <Text style={[typography.meta, { color: colors.textFaint }]}>
                  {formatDate(item.created_at)}
                </Text>
              </View>
            </Pressable>
          );
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    gap: spacing.md,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
    borderBottomWidth: hairline,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 8,
  },
  text: {
    flex: 1,
    gap: 2,
  },
});
