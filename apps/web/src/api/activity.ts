import { ActivityPage } from '@organizer/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { activityParams, type ActivityFilters } from '../lib/activity.ts';
import { deviceTimeZone } from '../lib/dates.ts';
import { useApi } from './context.tsx';

// The Activity feed (ADR-028): `GET /api/activity`, one infinite query per filter set.

/** Every Activity query starts with this key (a live change or an undo invalidates them all). */
export const activityKey = ['activity'] as const;

/** `GET /api/activity?…&limit=&cursor=`: pages of 100, newest first; `tz` the device's zone. */
export function useActivity(filters: ActivityFilters, spaceId: string, limit = 100) {
  const api = useApi();
  const params = activityParams(filters, spaceId, deviceTimeZone());
  const qs = params.toString();
  return useInfiniteQuery({
    queryKey: [...activityKey, qs, limit],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(qs);
      p.set('limit', String(limit));
      if (pageParam !== null) p.set('cursor', pageParam);
      return api.request('GET', `/api/activity?${p.toString()}`, { schema: ActivityPage });
    },
    getNextPageParam: (last) => last.nextCursor,
  });
}
