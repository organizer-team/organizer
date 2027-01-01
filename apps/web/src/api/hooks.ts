import type {
  ApiClient,
  MeResponse,
  PatchMeBody,
  SpaceListEntry,
  SpaceSummary,
} from '@organizer/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { readPreferences, savePreferences } from '../lib/appearance.ts';
import { setDateTimeFormat } from '../lib/dates.ts';
import { useApi } from './context.tsx';

export const meKey = ['me'] as const;
export const spacesKey = ['spaces'] as const;

type MePreferences = MeResponse['preferences'];

/**
 * Preference changes on their way to the server (one state per query client). The shown value of a key
 * is its latest pending change, else the last value the server confirmed; both the cached Me and the
 * first-paint cache hold shown values.
 */
interface PreferenceSync {
  /** Last confirmed values; before `/api/me` has loaded, the values shown before the first change. */
  confirmed: Partial<MePreferences>;
  /** Unanswered changes in the order made. */
  pending: Partial<MePreferences>[];
  /** Successful PATCHes so far: a GET that overlapped one may hold older values. */
  writes: number;
}

const syncs = new WeakMap<QueryClient, PreferenceSync>();

function preferenceSync(qc: QueryClient): PreferenceSync {
  let sync = syncs.get(qc);
  if (!sync) syncs.set(qc, (sync = { confirmed: {}, pending: [], writes: 0 }));
  return sync;
}

function withShown(sync: PreferenceSync, me: MeResponse): MeResponse {
  const preferences = Object.assign({}, me.preferences, sync.confirmed, ...sync.pending);
  return { ...me, preferences };
}

/** Writes the shown values to the cached Me (`me`: a newer one from the server) and the cache. */
function showPreferences(qc: QueryClient, sync: PreferenceSync, me?: MeResponse): void {
  qc.setQueryData<MeResponse>(meKey, (old) => {
    const base = me ?? old;
    return base && withShown(sync, base);
  });
  const { theme, style, dateFormat, timeFormat }: Partial<MePreferences> = Object.assign(
    {},
    sync.confirmed,
    ...sync.pending,
  );
  savePreferences({ theme, style });
  setDateTimeFormat({ dateFormat, timeFormat });
}

/** `GET /api/me` that never hides a pending change nor brings back values from before a PATCH. */
async function fetchMe(api: ApiClient, sync: PreferenceSync): Promise<MeResponse> {
  for (;;) {
    const { writes } = sync;
    const me = await api.getMe();
    if (writes !== sync.writes) continue; // a PATCH succeeded meanwhile: `me` may be older
    sync.confirmed = me.preferences;
    return withShown(sync, me);
  }
}

/** `GET /api/me`; its Theme and Style refresh the first-paint cache (localStorage). */
export function useMe() {
  const api = useApi();
  const qc = useQueryClient();
  const query = useQuery({ queryKey: meKey, queryFn: () => fetchMe(api, preferenceSync(qc)) });
  const prefs = query.data?.preferences;
  useEffect(() => {
    if (prefs) savePreferences({ theme: prefs.theme, style: prefs.style });
  }, [prefs]);
  return query;
}

/**
 * `PATCH /api/me` with an optimistic update: the cached Me and the Theme/Style cache change at once.
 * Requests are sent one after another in the order made (`scope`), so the server ends with the last
 * change too. A failure drops only its own change (see `PreferenceSync`). A running `GET /api/me` is
 * not cancelled: `fetchMe` applies the pending changes to its answer.
 */
export function useUpdateMe() {
  const api = useApi();
  const qc = useQueryClient();
  const sync = preferenceSync(qc);
  const settle = (change: Partial<MePreferences> | undefined) => {
    sync.pending = sync.pending.filter((p) => p !== change);
  };
  return useMutation<MeResponse, Error, PatchMeBody, Partial<MePreferences>>({
    scope: { id: 'update-me' },
    mutationFn: (body) => api.updateMe(body),
    onMutate: (body) => {
      if (sync.pending.length === 0)
        sync.confirmed = qc.getQueryData<MeResponse>(meKey)?.preferences ?? readPreferences();
      const change = { ...body.preferences };
      sync.pending = [...sync.pending, change];
      showPreferences(qc, sync);
      return change;
    },
    onError: (_err, _body, change) => {
      settle(change);
      showPreferences(qc, sync);
    },
    onSuccess: (me, _body, change) => {
      settle(change);
      sync.writes += 1;
      sync.confirmed = me.preferences;
      showPreferences(qc, sync, me);
    },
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
