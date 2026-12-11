import { useQuery } from '@tanstack/react-query';

import { fetchMyContext } from '@/lib/household';
import { queryKeys } from '@/lib/query-client';

/** Profile, households and members of the signed-in user (`get_my_context`). */
export function useMyContext(enabled = true) {
  return useQuery({
    queryKey: queryKeys.context,
    queryFn: ({ signal }) => fetchMyContext(signal),
    enabled,
    staleTime: 60 * 1000,
  });
}
