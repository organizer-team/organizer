import {
  ApiError,
  CreateInviteResponse,
  DeletionCheckResponse,
  FormerMembersResponse,
  InviteInfo,
  InvitesPage,
  Invite,
  Member,
  MembersResponse,
  SearchPage,
  SpaceSummary,
  TrashedSpacesResponse,
  type InviteRole,
  type SpaceRole,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { showToast } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { meKey, spacesKey } from './hooks.ts';
import { listKey } from './keys.ts';

// Search, spaces, members, invites and the account (plan section 5, step 7, phase 2; SR-*, SP-*,
// MB-*, IV-*, AC-*).

// ------------------------------------------------------------------------------------- search

/** The query as sent: NFC-normalised (the same text typed in another normalisation finds the same). */
export const normalizeQuery = (q: string) => q.normalize('NFC');

/** A query long enough for the API (2–200 code points). */
export const searchable = (q: string) => {
  const n = [...normalizeQuery(q)].length;
  return n >= 2 && n <= 200;
};

/** `GET /api/search` (cursor pages; `spaceId` boosts that space's matches to the front). */
export function useSearch(q: string, spaceId: string, limit = 50, enabled = true) {
  const api = useApi();
  const query = normalizeQuery(q);
  return useInfiniteQuery({
    enabled: enabled && searchable(query),
    queryKey: ['search', query, spaceId, limit],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams({ q: query, spaceId, limit: String(limit) });
      if (pageParam) p.set('cursor', pageParam);
      return api.request('GET', `/api/search?${p.toString()}`, { schema: SearchPage });
    },
    getNextPageParam: (last) => last.nextCursor,
    staleTime: 10_000,
  });
}

/** Where a search result (or a recent item) opens. */
export function itemUrl(i: { type: string; id: string; spaceId: string }): string {
  const s = `/s/${i.spaceId}`;
  switch (i.type) {
    case 'project':
      return `${s}/projects/${i.id}`;
    case 'area':
      return `${s}/areas/${i.id}`;
    case 'folder':
      return `${s}/resources/f/${i.id}`;
    case 'document':
      return `${s}/documents/${i.id}`;
    case 'task':
      return `${s}/tasks/${i.id}`;
    // an inbox entry has no page of its own yet (PR 12): the Inbox, where it lives
    case 'inbox':
      return `${s}/inbox`;
    default:
      return `${s}/calendar/events/${i.id}`;
  }
}

// ------------------------------------------------------------------------------------- spaces

/** The message of a space, member or invite error code (the API's codes, decided texts). */
export function peopleErrorText(err: unknown): string {
  const code = err instanceof ApiError ? err.code : '';
  switch (code) {
    case 'last_owner':
      return 'A space needs at least one owner. Make someone else an owner first.';
    case 'personal_space':
      return 'Your personal space can’t be shared or deleted.';
    case 'name_mismatch':
      return 'The name doesn’t match.';
    case 'conflict':
      return 'Someone renamed the space meanwhile — your change was not applied.';
    case 'forbidden':
      return 'Only owners can do this.';
    case 'invite_used':
      return 'This invite was already used.';
    case 'invite_revoked':
      return 'This invite was already revoked.';
    case 'invalid_request':
      return 'Check the fields and try again.';
    case 'not_found':
      return 'It no longer exists.';
    default:
      return 'Couldn’t update. Try again.';
  }
}

export function useRenameSpace(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { name: string; baseVersion: number }) =>
      api.request('PATCH', `/api/spaces/${spaceId}`, { body: v, schema: SpaceSummary }),
    onSuccess: () => showToast('Space renamed'),
    onError: (e) => showToast(peopleErrorText(e), { tone: 'error' }),
    onSettled: () => qc.invalidateQueries({ queryKey: spacesKey }),
  });
}

/** `DELETE /api/spaces/:id` (to the trash, owner only). */
export function useDeleteSpace(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.request('DELETE', `/api/spaces/${spaceId}`),
    onSettled: () => qc.invalidateQueries({ queryKey: spacesKey }),
  });
}

/** `GET /api/spaces/trash`: the trashed spaces I own. */
export function useTrashedSpaces() {
  const api = useApi();
  return useQuery({
    queryKey: ['spaces', 'trash'],
    queryFn: async () =>
      (await api.request('GET', '/api/spaces/trash', { schema: TrashedSpacesResponse })).spaces,
  });
}

export function useRestoreSpace() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; name: string }) =>
      api.request('POST', `/api/spaces/${v.id}/restore`, { schema: SpaceSummary }),
    onSuccess: (_s, v) => showToast(`“${v.name}” restored`),
    onError: (e) =>
      showToast(
        e instanceof ApiError && e.status === 404
          ? 'This space no longer exists'
          : 'Couldn’t restore the space.',
        { tone: 'error' },
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: ['spaces'] }),
  });
}

// ------------------------------------------------------------------------------------ members

const membersKey = (spaceId: string) => listKey(spaceId, 'members');

/** `GET /api/spaces/:id/members?former=true`. */
export function useFormerMembers(spaceId: string, enabled = true) {
  const api = useApi();
  return useQuery({
    enabled,
    queryKey: [...membersKey(spaceId), 'former'],
    queryFn: async () =>
      (
        await api.request('GET', `/api/spaces/${spaceId}/members?former=true`, {
          schema: FormerMembersResponse,
        })
      ).members,
  });
}

/** Current and former members of several spaces (one request each, the same cache entries as
 * `useMembers` and `useFormerMembers`), deduplicated by user: a current member wins over a former
 * one. `loading` while any request has no data yet. */
export function usePeopleOfSpaces(spaceIds: string[], enabled = true) {
  const api = useApi();
  const results = useQueries({
    queries: spaceIds.flatMap((spaceId) => [
      {
        enabled,
        queryKey: membersKey(spaceId),
        queryFn: () =>
          api.request('GET', `/api/spaces/${spaceId}/members`, { schema: MembersResponse }),
      },
      {
        enabled,
        queryKey: [...membersKey(spaceId), 'former'],
        queryFn: async () =>
          (
            await api.request('GET', `/api/spaces/${spaceId}/members?former=true`, {
              schema: FormerMembersResponse,
            })
          ).members,
      },
    ]),
  });
  const loading = results.some((r) => r.data === undefined);
  const members = new Map<string, { userId: string; name: string }>();
  const former = new Map<string, { userId: string; name: string }>();
  results.forEach((r, i) => {
    if (!r.data) return;
    const list =
      i % 2 === 0
        ? (r.data as MembersResponse).members
        : (r.data as FormerMembersResponse['members']);
    for (const m of list)
      (i % 2 === 0 ? members : former).set(m.userId, { userId: m.userId, name: m.name });
  });
  for (const id of members.keys()) former.delete(id);
  return { loading, members: [...members.values()], former: [...former.values()] };
}

export function useMemberActions(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: membersKey(spaceId) }),
      qc.invalidateQueries({ queryKey: spacesKey }),
    ]);
  const setRole = useMutation({
    mutationFn: (v: { userId: string; role: SpaceRole }) =>
      api.request('PATCH', `/api/spaces/${spaceId}/members/${v.userId}`, {
        body: { role: v.role },
        schema: Member,
      }),
    onSuccess: (m) => showToast(`${m.name} is now ${m.role}`),
    onError: (e) => showToast(peopleErrorText(e), { tone: 'error' }),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (v: { userId: string; name: string }) =>
      api.request('DELETE', `/api/spaces/${spaceId}/members/${v.userId}`),
    onSuccess: (_r, v) => showToast(`${v.name} was removed`),
    onError: (e) => showToast(peopleErrorText(e), { tone: 'error' }),
    onSettled: refresh,
  });
  /** Leaving is removing myself; errors are the caller's (the dialog shows them). */
  const leave = useMutation({
    mutationFn: (userId: string) =>
      api.request('DELETE', `/api/spaces/${spaceId}/members/${userId}`),
    onSettled: refresh,
  });
  return { setRole, remove, leave };
}

// ------------------------------------------------------------------------------------ invites

const invitesKey = (spaceId: string) => ['space', spaceId, 'invites'] as const;

/** `GET /api/spaces/:id/invites` (owner), newest first. */
export function useInvites(spaceId: string, enabled = true) {
  const api = useApi();
  return useInfiniteQuery({
    enabled,
    queryKey: invitesKey(spaceId),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request(
        'GET',
        `/api/spaces/${spaceId}/invites?limit=100${pageParam ? `&cursor=${pageParam}` : ''}`,
        { schema: InvitesPage },
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useInviteActions(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: invitesKey(spaceId) });
  const create = useMutation({
    mutationFn: (v: { email: string; role: InviteRole }) =>
      api.request('POST', `/api/spaces/${spaceId}/invites`, {
        body: v,
        schema: CreateInviteResponse,
      }),
    onSettled: refresh,
  });
  const revoke = useMutation({
    mutationFn: (inviteId: string) =>
      api.request('DELETE', `/api/spaces/${spaceId}/invites/${inviteId}`, { schema: Invite }),
    onSuccess: () => showToast('Invite revoked'),
    onError: (e) => showToast(peopleErrorText(e), { tone: 'error' }),
    onSettled: refresh,
  });
  return { create, revoke };
}

/** `GET /api/invites/:token` (needs a signed-in user: the checks include my email). */
export function useInviteInfo(token: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    enabled,
    queryKey: ['invite', token],
    queryFn: () =>
      api.request('GET', `/api/invites/${encodeURIComponent(token)}`, { schema: InviteInfo }),
    retry: false,
  });
}

export function useAcceptInvite() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api.request('POST', '/api/invites/accept', { body: { token }, schema: SpaceSummary }),
    onSuccess: () => qc.invalidateQueries({ queryKey: spacesKey }),
  });
}

// ------------------------------------------------------------------------------------ account

/** `GET /api/me/deletion-check`: shared spaces where I am the only owner. */
export function useDeletionCheck(enabled: boolean) {
  const api = useApi();
  return useQuery({
    enabled,
    queryKey: [...meKey, 'deletion-check'],
    queryFn: async () =>
      (await api.request('GET', '/api/me/deletion-check', { schema: DeletionCheckResponse }))
        .blockedBy,
    staleTime: 0,
  });
}

/** `DELETE /api/me` `{ confirmEmail }` (204); errors are the caller's. */
export function useDeleteMe() {
  const api = useApi();
  return useMutation({
    mutationFn: (confirmEmail: string) =>
      api.request('DELETE', '/api/me', { body: { confirmEmail } }),
  });
}
