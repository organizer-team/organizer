import type { QueryParams } from '@organizer/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useApi } from './context.tsx';
import { activityKey } from './keys.ts';

/** `GET /api/spaces/:spaceId/activity` (cursor-paginated, newest first). */
export function useActivity(
  spaceId: string,
  query: QueryParams = {},
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: activityKey(spaceId, query),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      api.listActivity(spaceId, pageParam ? { ...query, cursor: pageParam } : query),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}
