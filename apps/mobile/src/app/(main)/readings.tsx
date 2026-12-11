import { useQuery } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StateMessage } from '@/components/state-message';
import { errorMessage } from '@/lib/error-message';
import { fetchLibraryTotals, fetchReadingStats } from '@/lib/libraries';
import { queryKeys } from '@/lib/query-client';
import { formatMemberStat, rankMembers, type MemberStat } from '@/lib/reading-stats';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { hairline, radius, spacing, typography, useColors } from '@/theme';

const numberFormat = new Intl.NumberFormat('fr-FR');

/** "Lectures": for each person of the active library, the share of its works they have read. */
export default function ReadingsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const { household, activeMember, me } = useHousehold();

  const stats = useQuery({
    queryKey: queryKeys.readingStats(household.id),
    queryFn: ({ signal }) => fetchReadingStats(household.id, signal),
  });
  const totals = useQuery({
    queryKey: queryKeys.libraryTotals(household.id),
    queryFn: ({ signal }) => fetchLibraryTotals(household.id, signal),
  });

  const header = <Stack.Screen options={{ headerShown: true, title: strings.readings.title }} />;

  if (stats.isPending) {
    return (
      <>
        {header}
        <StateMessage message={strings.common.loading} loading />
      </>
    );
  }
  if (stats.isError) {
    return (
      <>
        {header}
        <StateMessage
          tone="error"
          message={strings.readings.loadError}
          hint={errorMessage(stats.error)}
          onRetry={() => void stats.refetch()}
        />
      </>
    );
  }

  const works = stats.data.works_count;
  const rows = rankMembers(stats.data.members, works);
  const nobody = rows.every((row) => row.read_count === 0);

  return (
    <ScrollView
      style={{ backgroundColor: colors.bg }}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={
        <RefreshControl
          refreshing={stats.isRefetching}
          onRefresh={() => {
            void stats.refetch();
            void totals.refetch();
          }}
          tintColor={colors.textFaint}
        />
      }
      contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + spacing.xxl * 2 }]}
    >
      {header}
      <View style={styles.head}>
        <Text style={[typography.kicker, { color: colors.textMuted }]}>
          {strings.readings.kicker}
        </Text>
        <Text style={[typography.heading, { color: colors.text }]} accessibilityRole="header">
          {household.name}
        </Text>
        <Text style={[typography.body, { color: colors.textMuted }]}>{strings.readings.intro}</Text>
      </View>

      <View style={[styles.totals, { borderColor: colors.line }]}>
        <Total label={strings.readings.works} value={works} />
        <Total label={strings.readings.copies} value={totals.data?.copies} />
        <Total label={strings.readings.lentOut} value={totals.data?.lentOut} />
      </View>

      {works === 0 ? (
        <Text style={[typography.body, { color: colors.textFaint }]}>{strings.readings.empty}</Text>
      ) : (
        <View style={styles.rows}>
          {nobody ? (
            <Text style={[typography.meta, { color: colors.textFaint }]}>
              {strings.readings.nobody}
            </Text>
          ) : null}
          {rows.map((row) => (
            <MemberRow
              key={row.member_id}
              row={row}
              works={works}
              isMe={row.member_id === me.id}
              active={row.member_id === activeMember.id}
            />
          ))}
        </View>
      )}
    </ScrollView>
  );
}

function Total({ label, value }: { label: string; value: number | undefined }) {
  const colors = useColors();
  return (
    <View style={styles.total} accessible accessibilityLabel={`${label} : ${value ?? '—'}`}>
      <Text style={[typography.title, { color: colors.text }]}>
        {value === undefined ? '—' : numberFormat.format(value)}
      </Text>
      <Text style={[typography.meta, { color: colors.textFaint }]}>{label}</Text>
    </View>
  );
}

function MemberRow({
  row,
  works,
  isMe,
  active,
}: {
  row: MemberStat;
  works: number;
  isMe: boolean;
  active: boolean;
}) {
  const colors = useColors();
  const name = isMe ? strings.readings.you(row.display_name) : row.display_name;
  const line = formatMemberStat(row, works);
  return (
    <View
      style={[
        styles.row,
        active && { backgroundColor: colors.accentWash, borderColor: colors.accent },
        !active && { borderColor: 'transparent' },
      ]}
      accessible
      accessibilityLabel={
        strings.readings.rowLabel(name, line) + (active ? `. ${strings.readings.active}` : '')
      }
    >
      <View style={styles.rowHead}>
        <Text style={[typography.body, styles.name, { color: colors.text }]} numberOfLines={1}>
          {name}
        </Text>
        <Text style={[typography.meta, { color: colors.textMuted }]}>{line}</Text>
      </View>
      <View style={[styles.track, { backgroundColor: colors.inset }]}>
        <View
          style={[styles.bar, { backgroundColor: colors.accent, width: `${row.share * 100}%` }]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.xl,
    paddingHorizontal: spacing.xl,
    paddingTop: spacing.lg,
  },
  head: {
    gap: spacing.xs,
  },
  totals: {
    flexDirection: 'row',
    borderTopWidth: hairline,
    borderBottomWidth: hairline,
    paddingVertical: spacing.md,
  },
  total: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  rows: {
    gap: spacing.sm,
  },
  row: {
    gap: spacing.sm,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: hairline * 2,
  },
  rowHead: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: spacing.md,
  },
  name: {
    flex: 1,
  },
  track: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
  },
  bar: {
    height: 8,
    borderRadius: 4,
  },
});
