import type { MeResponse, PatchMeBody, SpaceListEntry, SpaceSummary } from '@organizer/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { savePreferences } from '../lib/appearance.ts';
import { useApi } from './context.tsx';

export const meKey = ['me'] as const;
export const spacesKey = ['spaces'] as const;

/** `GET /api/me`; its Theme and Style refresh the first-paint cache (localStorage). */
export function useMe() {
  const api = useApi();
  const query = useQuery({ queryKey: meKey, queryFn: () => api.getMe() });
  const prefs = query.data?.preferences;
  useEffect(() => {
    if (prefs) savePreferences({ theme: prefs.theme, style: prefs.style });
  }, [prefs]);
  return query;
}

/**
 * `PATCH /api/me` with an optimistic update: the cached Me and the Theme/Style cache change at once
 * and are rolled back when the request fails.
 */
export function useUpdateMe() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation<MeResponse, Error, PatchMeBody, { previous: MeResponse | undefined }>({
    mutationFn: (body) => api.updateMe(body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: meKey });
      const previous = qc.getQueryData<MeResponse>(meKey);
      if (body.preferences) {
        if (previous) {
          qc.setQueryData<MeResponse>(meKey, {
            ...previous,
            preferences: { ...previous.preferences, ...body.preferences },
          });
        }
        savePreferences({ theme: body.preferences.theme, style: body.preferences.style });
      }
      return { previous };
    },
    onError: (_err, _body, ctx) => {
      if (ctx?.previous) {
        qc.setQueryData(meKey, ctx.previous);
        const { theme, style } = ctx.previous.preferences;
        savePreferences({ theme, style });
      }
    },
    onSuccess: (me) => qc.setQueryData(meKey, me),
  });
}

/** Personal space first, then by name (locale compare), then id. */
export function sortSpaces(spaces: SpaceListEntry[]): SpaceListEntry[] {
  return [...spaces].sort(
    (a, b) =>
      Number(b.isPersonal) - Number(a.isPersonal) ||
      a.name.localeCompare(b.name) ||
      a.id.localeCompare(b.id),
  );
}

/** `GET /api/spaces`, sorted for the switcher. */
export function useSpaces() {
  const api = useApi();
  return useQuery({ queryKey: spacesKey, queryFn: () => api.getSpaces(), select: sortSpaces });
}

/** `POST /api/spaces`; the list is refetched afterwards. */
export function useCreateSpace() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation<SpaceSummary, Error, string>({
    mutationFn: (name) => api.createSpace(name),
    onSuccess: async (space) => {
      qc.setQueryData<SpaceListEntry[]>(spacesKey, (old) =>
        old ? [...old, { ...space, memberCount: 1 }] : old,
      );
      await qc.invalidateQueries({ queryKey: spacesKey });
    },
  });
}
