import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from './context.tsx';

export interface TrashedSpace {
  id: string;
  name: string;
  deletedAt: string;
  purgeAt: string;
}

export interface InviteInfo {
  spaceId: string;
  spaceName: string;
  inviterName: string | null;
  inviterAvatarUrl: string | null;
  role: 'editor' | 'viewer';
  expiresAt: string;
}

export interface BlockingSpace {
  id: string;
  name: string;
}

export const trashedSpacesKey = ['spaces', 'trashed'] as const;
export const inviteInfoKey = (token: string) => ['invite', token] as const;
export const deletionCheckKey = ['me', 'deletion-check'] as const;

export function useTrashedSpaces() {
  const api = useApi();
  return useQuery({
    queryKey: trashedSpacesKey,
    queryFn: () =>
      api.request<{ spaces: TrashedSpace[] }>('GET', '/api/spaces/trashed').then((r) => r.spaces),
  });
}

export function useRestoreSpace() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (spaceId: string) => api.request<void>('POST', `/api/spaces/${spaceId}/restore`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: trashedSpacesKey });
      void qc.invalidateQueries({ queryKey: ['spaces'] });
    },
  });
}

export function useInviteInfo(token: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: inviteInfoKey(token),
    queryFn: () => api.request<InviteInfo>('GET', `/api/invites/${encodeURIComponent(token)}`),
    enabled: enabled && Boolean(token),
  });
}

export function useAcceptInvite() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      api.request<{ id: string; name: string }>(
        'POST',
        `/api/invites/${encodeURIComponent(token)}/accept`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['spaces'] });
    },
  });
}

export function useDeletionCheck(enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: deletionCheckKey,
    queryFn: () =>
      api
        .request<{ blockingSpaces: BlockingSpace[] }>('GET', '/api/me/deletion-check')
        .then((r) => r.blockingSpaces),
    enabled,
  });
}

export function useDeleteMe() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (confirm: string) => api.request<void>('DELETE', '/api/me', { body: { confirm } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
}
