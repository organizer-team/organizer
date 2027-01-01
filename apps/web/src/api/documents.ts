import {
  DocumentMeta,
  DocumentRevisionContent,
  ItemLinksResponse,
  RevisionsPage,
} from '@organizer/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey, listKey } from './keys.ts';
import { pageLinksFilter, type Owner } from './task.ts';

// Documents (plan section 5, step 6; DC-*, VH-*): the metadata, its links, create, and the version
// history (revisions and a version's text). The text itself is co-edited (`src/collab`).

/** The document page's URL. */
export const documentPath = (spaceId: string, id: string) => `/s/${spaceId}/documents/${id}`;

/** `GET /api/documents/:id`. */
export function useDocument(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey('document', id),
    enabled: id !== '',
    queryFn: () => api.request('GET', `/api/documents/${id}`, { schema: DocumentMeta }),
  });
}

export type DocumentEntityKind = 'document' | 'task' | 'event' | 'inbox';

const ITEM_LINKS_PATH: Record<DocumentEntityKind, string> = {
  document: 'documents',
  task: 'tasks',
  event: 'events',
  inbox: 'inbox-entries',
};

export const documentLinksKey = (id: string, kind: DocumentEntityKind = 'document') =>
  [...entityKey(kind, id), 'links'] as const;

/** `GET /api/<kind>/:id/links`: the home and the project and area chips. */
export function useDocumentLinks(
  id: string,
  enabled = true,
  kind: DocumentEntityKind = 'document',
) {
  const api = useApi();
  return useQuery({
    queryKey: documentLinksKey(id, kind),
    enabled: enabled && id !== '',
    queryFn: () =>
      api.request('GET', `/api/${ITEM_LINKS_PATH[kind]}/${id}/links`, {
        schema: ItemLinksResponse,
      }),
  });
}

/** Every query showing a document: the pages that link it, the lists, the document itself. */
export async function refreshDocument(qc: QueryClient, spaceId: string, id: string) {
  await Promise.all([
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'documents') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'counts') }),
    qc.invalidateQueries(pageLinksFilter(spaceId)),
    ...(id ? [qc.invalidateQueries({ queryKey: entityKey('document', id) })] : []),
  ]);
}

/**
 * `POST /api/documents` (title empty by default) into the Resources root, linked on a project or area
 * page (`linkTo`); `home: 'inbox'` (the Inbox capture) keeps it in the Inbox (ADR-037); an error
 * shows the toast.
 */
export function useCreateDocument(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { title?: string; linkTo?: Owner[]; home?: 'inbox' }) =>
      api.request('POST', '/api/documents', {
        body: {
          spaceId,
          title: v.title ?? '',
          ...(v.home ? { home: v.home } : {}),
          ...(v.linkTo && v.linkTo.length > 0 ? { linkTo: v.linkTo } : {}),
        },
        schema: DocumentMeta,
      }),
    onError: () => showUpdateFailed(),
    onSuccess: (d) => qc.setQueryData(entityKey('document', d.id), d),
    onSettled: (d) => refreshDocument(qc, spaceId, d?.id ?? ''),
  });
}

export const revisionsKey = (id: string) => [...entityKey('document', id), 'revisions'] as const;

/** `GET /api/documents/:id/revisions`, newest first, 100 per page ("Load more"). */
export function useRevisions(id: string, enabled: boolean) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: revisionsKey(id),
    enabled,
    initialPageParam: null as string | null,
    // every kind the item had, one numbering (capture-classify.md 7, PR 13)
    queryFn: ({ pageParam }) =>
      api.request(
        'GET',
        `/api/documents/${id}/revisions${pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : ''}`,
        { schema: RevisionsPage },
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
}

/** The text of a version (`GET /api/documents/:id/revisions/:version/content`, read only). */
export function useRevisionContent(id: string, version: number | null) {
  const api = useApi();
  return useQuery({
    queryKey: [...revisionsKey(id), version, 'content'],
    enabled: version !== null,
    staleTime: Infinity,
    queryFn: () =>
      api.request('GET', `/api/documents/${id}/revisions/${version}/content`, {
        schema: DocumentRevisionContent,
      }),
  });
}
