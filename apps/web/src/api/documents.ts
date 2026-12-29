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

export const documentLinksKey = (id: string) => [...entityKey('document', id), 'links'] as const;

/** `GET /api/documents/:id/links`: the home and the project and area chips. */
export function useDocumentLinks(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: documentLinksKey(id),
    enabled: enabled && id !== '',
    queryFn: () => api.request('GET', `/api/documents/${id}/links`, { schema: ItemLinksResponse }),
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

/**
 * One page of `GET /api/documents/:id/revisions` with only the revisions of this kind (capture-classify.md
 * 7: an item's list has every kind it had; other kinds are not shown, previewed or restored here yet,
 * PR 13). A page left empty by the filter is followed by the next one, so the list never stops early;
 * a short page keeps its `nextCursor` ("Load more").
 */
async function ownKindPage(
  get: (cursor: string | null) => Promise<RevisionsPage>,
  cursor: string | null,
): Promise<RevisionsPage> {
  for (;;) {
    const page = await get(cursor);
    const items = page.items.filter((r) => r.entityKind === 'document');
    if (items.length > 0 || page.nextCursor === null) return { items, nextCursor: page.nextCursor };
    cursor = page.nextCursor;
  }
}

/** `GET /api/documents/:id/revisions`, newest first, 100 per page ("Load more"). */
export function useRevisions(id: string, enabled: boolean) {
  const api = useApi();
  return useInfiniteQuery({
    queryKey: revisionsKey(id),
    enabled,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      ownKindPage(
        (c) =>
          api.request(
            'GET',
            `/api/documents/${id}/revisions${c ? `?cursor=${encodeURIComponent(c)}` : ''}`,
            { schema: RevisionsPage },
          ),
        pageParam,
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
