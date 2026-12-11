import { COPY_STATUSES, type CopyStatus } from '@exlibris/shared';
import { useQuery } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { ActivityIndicator, Text } from 'react-native';

import { ChoiceList, type Choice } from '@/components/choice-list';
import { Sheet } from '@/components/sheet';
import { useLibraryFilters } from '@/hooks/use-library';
import { errorMessage } from '@/lib/error-message';
import { fetchLocations } from '@/lib/library';
import { libraryFiltersStore } from '@/lib/library-filters-store';
import { queryKeys } from '@/lib/query-client';
import { useHousehold } from '@/providers/household';
import { strings } from '@/strings';
import { typography, useColors } from '@/theme';

/** Location or copy-status filter of the library. */
export default function LibraryFilterSheet() {
  const { kind } = useLocalSearchParams<{ kind: 'location' | 'status' }>();
  return kind === 'status' ? <StatusFilter /> : <LocationFilter />;
}

function StatusFilter() {
  const filters = useLibraryFilters();
  const choices: Choice<CopyStatus | null>[] = [
    { value: null, label: strings.library.allStatuses },
    ...COPY_STATUSES.map((status) => ({ value: status, label: strings.copyStatus[status] })),
  ];
  return (
    <Sheet title={strings.library.filterTitle.status}>
      <ChoiceList
        choices={choices}
        selected={filters.status}
        onSelect={(status) => {
          libraryFiltersStore.update({ status });
          router.back();
        }}
      />
    </Sheet>
  );
}

function LocationFilter() {
  const colors = useColors();
  const filters = useLibraryFilters();
  const { household } = useHousehold();
  // From Postgres: works even when search is unavailable.
  const locations = useQuery({
    queryKey: queryKeys.locations(household.id),
    queryFn: () => fetchLocations(household.id),
  });

  const choices: Choice<string | null>[] = [
    { value: null, label: strings.library.allLocations },
    ...(locations.data ?? []).map((location) => ({ value: location, label: location })),
  ];

  return (
    <Sheet title={strings.library.filterTitle.location} scroll>
      {locations.isPending ? <ActivityIndicator color={colors.textFaint} /> : null}
      {locations.isError ? (
        <Text style={[typography.body, { color: colors.danger }]}>
          {errorMessage(locations.error)}
        </Text>
      ) : null}
      {locations.isSuccess && locations.data.length === 0 ? (
        <Text style={[typography.body, { color: colors.textMuted }]}>
          {strings.library.noLocation}
        </Text>
      ) : null}
      <ChoiceList
        choices={choices}
        selected={filters.location}
        onSelect={(location) => {
          libraryFiltersStore.update({ location });
          router.back();
        }}
      />
    </Sheet>
  );
}
