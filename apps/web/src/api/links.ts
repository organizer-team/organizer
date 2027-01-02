import type { BatchLinksBody, CreateLinkBody, PatchLinkBody } from '@organizer/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from './context.tsx';
import { agendaKey, linksKey } from './keys.ts';

/** `GET /api/entities/:id/links`. */
export function useEntityLinks(entityId: string | undefined, options?: { enabled?: boolean }) {
  const api = useApi();
  return useQuery({
    queryKey: linksKey(entityId ?? ''),
    queryFn: () => api.listEntityLinks(entityId!),
    enabled: (options?.enabled ?? true) && Boolean(entityId),
  });
}

/** `POST /api/links`. */
export function useCreateLink() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateLinkBody) => api.createLink(body),
    onSuccess: (link) => {
      void qc.invalidateQueries({ queryKey: linksKey(link.sourceId) });
      void qc.invalidateQueries({ queryKey: linksKey(link.targetId) });
      void qc.invalidateQueries({ queryKey: agendaKey(link.spaceId) });
    },
  });
}

/** `POST /api/links/batch`. */
export function useCreateLinksBatch() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: BatchLinksBody) => api.createLinksBatch(body),
    onSuccess: ({ links }) => {
      const entityIds = new Set<string>();
      const spaceIds = new Set<string>();
      for (const link of links) {
        entityIds.add(link.sourceId);
        entityIds.add(link.targetId);
        spaceIds.add(link.spaceId);
      }
      for (const id of entityIds) void qc.invalidateQueries({ queryKey: linksKey(id) });
      for (const spaceId of spaceIds) void qc.invalidateQueries({ queryKey: agendaKey(spaceId) });
    },
  });
}

/** `PATCH /api/links/:id`. */
export function useUpdateLink() {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatchLinkBody }) => api.patchLink(id, body),
    onSuccess: (link) => {
      void qc.invalidateQueries({ queryKey: linksKey(link.sourceId) });
      void qc.invalidateQueries({ queryKey: linksKey(link.targetId) });
    },
  });
}

/** `DELETE /api/links/:id`. */
export function useDeleteLink(context?: {
  sourceId?: string;
  targetId?: string;
  spaceId?: string;
}) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteLink(id),
    onSuccess: () => {
      if (context?.sourceId) void qc.invalidateQueries({ queryKey: linksKey(context.sourceId) });
      if (context?.targetId) void qc.invalidateQueries({ queryKey: linksKey(context.targetId) });
      if (!context?.sourceId && !context?.targetId) {
        void qc.invalidateQueries({
          predicate: (q) => q.queryKey[0] === 'entity' && q.queryKey[2] === 'links',
        });
      }
      if (context?.spaceId) void qc.invalidateQueries({ queryKey: agendaKey(context.spaceId) });
    },
  });
}
