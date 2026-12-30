import {
  ApiError,
  InboxEntry,
  KindBatchResponse,
  KindChangeResult,
  MAX_SEND_BATCH,
  SendBatchResponse,
  type InboxItem,
  type ItemType,
  type KindBatchResult,
  type SendBatchResult,
} from '@organizer/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { todayLocal } from '../lib/dates.ts';
import { readyOpenPath } from '../lib/item-paths.ts';
import { applyOptimistic, updateListItems } from '../lib/optimistic.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useApi } from './context.tsx';
import { entityKey, listKey } from './keys.ts';
import {
  linkBatch,
  moveItem,
  refreshItemLinks,
  refreshStorage,
  titleOf,
  type ItemRef,
  type LinkTarget,
} from './storage.ts';

// Capture and classify in the Inbox (capture-classify.md 3, 5; CC-01, CC-03, CC-04; PR 12): capture
// a neutral inbox entry, change its type (Type ▾, `POST /api/items/:id/kind`, batch
// `…/kind-batch`), file it in its kind's home (Ready, `…/send`, batch `…/send-batch`). Every
// action reports per item (failures keep their reason) and offers ONE Undo for the rest.

/** The device's local date: every type change sends it (an event without a date: all-day today). */
export const localToday = () => todayLocal();

/** The note of a type change that cut a text (warning `description_truncated`, ADR-038). */
export const TRUNCATED_TEXT = 'Text was shortened to 10 000 characters';

/** "a task", "an event", … and plurals, for the toasts. */
export const kindNoun: Record<ItemType, { one: string; many: string; a: string }> = {
  task: { one: 'task', many: 'tasks', a: 'a task' },
  event: { one: 'event', many: 'events', a: 'an event' },
  document: { one: 'document', many: 'documents', a: 'a document' },
  inbox: { one: 'inbox entry', many: 'inbox entries', a: 'an inbox entry' },
};

/** Where Ready files a kind (the toast's "to …"). */
export const readyHome = (type: ItemType) =>
  type === 'task' ? 'Tasks' : type === 'event' ? 'Calendar' : 'Resources';

/** The reason of a failed entry, as shown next to its row ("Not changed: …"). */
export function reasonText(code: string): string {
  switch (code) {
    case 'conflict':
      return 'Not changed: edited by someone meanwhile';
    case 'not_classified':
      return 'Choose a type first';
    case 'not_in_inbox':
      return 'Not changed: no longer in the Inbox';
    case 'forbidden':
      return 'Not changed: viewers can’t make changes';
    case 'not_found':
      return 'Not changed: it no longer exists';
    case 'archived':
      return 'Not changed: archived and read only';
    case 'already_linked':
      return 'Already linked there';
    case 'parent_trashed':
      return 'Not filed: that folder is in the Trash';
    default:
      return 'Not changed: try again';
  }
}

const codeOf = (err: unknown) => (err instanceof ApiError ? err.code : 'internal_error');

/** The Inbox list's cached row of `id` (its kind, version and links), if loaded. */
export function cachedInboxItem(qc: QueryClient, spaceId: string, id: string) {
  for (const [, data] of qc.getQueriesData<{ pages: { items: InboxItem[] }[] }>({
    queryKey: listKey(spaceId, 'inbox'),
  })) {
    for (const p of data?.pages ?? []) {
      const hit = p.items.find((i) => i.id === id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** Puts a changed item (a type change's answer) into the cached Inbox list, keeping its chips. */
function replaceInList(qc: QueryClient, spaceId: string, type: ItemType, item: unknown) {
  const next = item as { id: string };
  updateListItems<InboxItem>(qc, listKey(spaceId, 'inbox'), (items) =>
    items.map((i) => (i.id === next.id ? ({ ...next, type, links: i.links } as InboxItem) : i)),
  );
  qc.setQueryData(entityKey(type, next.id), item);
}

/** Runs `fn` over `items` in chunks of the API's batch limit; results in the input order. */
async function chunked<T, R>(
  items: T[],
  fn: (chunk: T[]) => Promise<R[]>,
  failAll: (code: string) => R,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += MAX_SEND_BATCH) {
    const chunk = items.slice(i, i + MAX_SEND_BATCH);
    try {
      const r = await fn(chunk);
      out.push(...chunk.map((_c, j) => r[j] ?? failAll('internal_error')));
    } catch (err) {
      out.push(...chunk.map(() => failAll(codeOf(err))));
    }
  }
  return out;
}

// ------------------------------------------------------------------------------- capture

/** `POST /api/inbox-entries`: a neutral entry (Title, optional Text) in the Inbox. */
export function useCaptureEntry(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { title: string; description?: string; text?: string }) => {
      const desc = v.description ?? v.text;
      return api.request('POST', '/api/inbox-entries', {
        body: { spaceId, title: v.title, ...(desc ? { description: desc } : {}) },
        schema: InboxEntry,
      });
    },
    onSuccess: (e) => qc.setQueryData(entityKey('inbox', e.id), e),
    onError: () => showUpdateFailed(),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

/** `GET /api/inbox-entries/:id`. */
export function useInboxEntry(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey('inbox', id),
    enabled: enabled && id !== '',
    queryFn: () => api.request('GET', `/api/inbox-entries/${id}`, { schema: InboxEntry }),
  });
}

/** `PATCH /api/inbox-entries/:id` (title or text; a conflict shows a toast and refetches). */
export function useUpdateInboxEntry(spaceId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { baseVersion: number; title?: string; description?: string }) =>
      api.request('PATCH', `/api/inbox-entries/${id}`, { body: v, schema: InboxEntry }),
    onSuccess: (e) => {
      qc.setQueryData(entityKey('inbox', id), e);
      replaceInList(qc, spaceId, 'inbox', e);
    },
    onError: (err) =>
      showToast(
        codeOf(err) === 'conflict'
          ? 'Changed by someone meanwhile — your change was not applied'
          : 'Couldn’t update. Try again',
        { tone: 'error' },
      ),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}

// ------------------------------------------------------------------------- classify (batch)

/** One finished entry of a batch: the item as it was before and what the Undo needs. */
interface Done {
  item: ItemRef;
  /** Type: the new kind and its version (the Undo's `baseVersion`). */
  kind?: ItemType;
  version?: number;
  linkId?: string;
}

export type BatchOp =
  /** Ready: files each item in its kind's home (`folderId`: a document's folder, null the root). */
  | { op: 'ready'; folders?: Record<string, string | null> }
  /** Type: every item becomes `kind` (mixed kinds allowed; the same kind is a no-op). */
  | { op: 'type'; kind: ItemType }
  | { op: 'link'; target: LinkTarget }
  | { op: 'delete' };

export interface BatchOutcome {
  done: ItemRef[];
  /** The items that failed, by id, with the reason shown next to their row. */
  failed: Map<string, string>;
}

async function runBatch(
  api: ReturnType<typeof useApi>,
  items: ItemRef[],
  v: BatchOp,
): Promise<{
  done: Done[];
  failed: Map<string, string>;
  results: unknown[];
  /** A type change cut a text at 10 000 characters (`description_truncated`). */
  truncated?: boolean;
}> {
  const done: Done[] = [];
  const failed = new Map<string, string>();
  if (v.op === 'ready') {
    // an inbox entry has no home yet: never sent
    const typed = items.filter((i) => i.type !== 'inbox');
    for (const i of items) if (i.type === 'inbox') failed.set(i.id, reasonText('not_classified'));
    const results = await chunked<ItemRef, SendBatchResult>(
      typed,
      async (chunk) =>
        (
          await api.request('POST', '/api/items/send-batch', {
            body: {
              items: chunk.map((i) => ({
                id: i.id,
                baseVersion: i.version,
                ...(i.type === 'document' && v.folders?.[i.id]
                  ? { folderId: v.folders[i.id] }
                  : {}),
              })),
            },
            schema: SendBatchResponse,
          })
        ).results,
      (error) => ({ error }),
    );
    typed.forEach((item, i) => {
      const r = results[i]!;
      if ('error' in r) failed.set(item.id, reasonText(r.error));
      else done.push({ item });
    });
    return { done, failed, results };
  }
  if (v.op === 'type') {
    const results = await chunked<ItemRef, KindBatchResult>(
      items,
      async (chunk) =>
        (
          await api.request('POST', '/api/items/kind-batch', {
            body: {
              today: localToday(),
              items: chunk.map((i) => ({ id: i.id, kind: v.kind, baseVersion: i.version })),
            },
            schema: KindBatchResponse,
          })
        ).results,
      (error) => ({ error }),
    );
    items.forEach((item, i) => {
      const r = results[i]!;
      if ('error' in r) failed.set(item.id, reasonText(r.error));
      else done.push({ item, kind: v.kind, version: r.item.version });
    });
    const truncated = results.some((r) => 'ok' in r && r.warnings.length > 0);
    return { done, failed, results, truncated };
  }
  if (v.op === 'link') {
    const results = await linkBatch(
      api,
      'add',
      items.map((i) => ({ from: { type: v.target.type, id: v.target.id }, to: { id: i.id } })),
    );
    items.forEach((item, i) => {
      const r = results[i];
      if (!r || 'error' in r) failed.set(item.id, reasonText(r && 'error' in r ? r.error : ''));
      else done.push({ item, linkId: r.link?.id });
    });
    return { done, failed, results };
  }
  const rs = await Promise.allSettled(
    items.map((i) => api.request('DELETE', `/api/${pluralOf(i.type)}/${i.id}`)),
  );
  rs.forEach((r, i) => {
    if (r.status === 'fulfilled') done.push({ item: items[i]! });
    else failed.set(items[i]!.id, reasonText(codeOf(r.reason)));
  });
  return { done, failed, results: [] };
}

const pluralOf = (t: ItemType) =>
  t === 'inbox' ? 'inbox-entries' : t === 'document' ? 'documents' : `${t}s`;

/** Undo of `runBatch`; resolves with the number of items that could not be reverted. */
async function undoBatch(
  api: ReturnType<typeof useApi>,
  done: Done[],
  v: BatchOp,
): Promise<number> {
  const count = (rs: PromiseSettledResult<unknown>[]) =>
    rs.filter((r) => r.status === 'rejected').length;
  if (v.op === 'ready')
    return count(
      await Promise.allSettled(done.map((d) => moveItem(api, d.item, { home: 'inbox' }))),
    );
  if (v.op === 'delete')
    return count(
      await Promise.allSettled(
        done.map((d) =>
          api.request('POST', `/api/${pluralOf(d.item.type)}/${d.item.id}/restore`, { body: {} }),
        ),
      ),
    );
  if (v.op === 'link') {
    const ids = done.flatMap((d) => (d.linkId ? [d.linkId] : []));
    if (ids.length === 0) return 0;
    const rs = await linkBatch(api, 'remove', ids);
    return rs.filter((r) => 'error' in r).length;
  }
  // type: each changed item back to its previous kind (unchanged ones need nothing)
  const back = done.filter((d) => d.item.type !== d.kind);
  if (back.length === 0) return 0;
  const results = await chunked<Done, KindBatchResult>(
    back,
    async (chunk) =>
      (
        await api.request('POST', '/api/items/kind-batch', {
          body: {
            today: localToday(),
            items: chunk.map((d) => ({ id: d.item.id, kind: d.item.type, baseVersion: d.version })),
          },
          schema: KindBatchResponse,
        })
      ).results,
    (error) => ({ error }),
  );
  return results.filter((r) => 'error' in r).length;
}

/** The toast text of a batch on `n` items (`first`: the only item when n = 1). */
export function batchText(v: BatchOp, done: ItemRef[]): string {
  const n = done.length;
  const first = done[0];
  const what = n === 1 && first ? `“${titleOf(first.title, first.type)}”` : `${n} items`;
  if (v.op === 'ready') {
    if (n === 1 && first) return `Moved ${what} to ${readyHome(first.type)}`;
    return `Filed ${what}`;
  }
  if (v.op === 'type')
    return n === 1
      ? `${what} is ${kindNoun[v.kind].a} now`
      : `${n} items are ${kindNoun[v.kind].many} now`;
  if (v.op === 'link') return `Linked ${what} to ${v.target.title}`;
  return `Moved ${what} to Trash`;
}

/**
 * Ready, Type, Link and Delete of one or many Inbox items (CC-03, CC-04): Ready and Delete take the
 * rows out of the list at once; the requests run (batches: one request per 100 entries, each entry
 * on its own); ONE toast with Undo reverts every item that succeeded and names the failures; the
 * caller keeps the failed ones selected with their reason (`BatchOutcome.failed`).
 */
export function useInboxBatch(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const source = listKey(spaceId, 'inbox');
  return useMutation({
    mutationFn: (v: { items: ItemRef[]; action: BatchOp }) => runBatch(api, v.items, v.action),
    onMutate: async (v) => {
      if (v.action.op !== 'ready' && v.action.op !== 'delete') return { rollback: () => {} };
      const leaving = new Set(
        v.items.filter((i) => v.action.op === 'delete' || i.type !== 'inbox').map((i) => i.id),
      );
      const rollback = await applyOptimistic(qc, [source], () =>
        updateListItems<{ id?: string }>(qc, source, (items) =>
          items.filter((x) => !(x.id && leaving.has(x.id))),
        ),
      );
      return { rollback };
    },
    onSuccess: ({ done, failed, results, truncated }, v, ctx) => {
      if (v.action.op === 'type') {
        // the rows switch kind at once (the list refetches after)
        results.forEach((r) => {
          const res = r as KindBatchResult;
          if ('ok' in res && v.action.op === 'type')
            replaceInList(qc, spaceId, v.action.kind, res.item);
        });
      }
      if (done.length === 0) {
        ctx?.rollback();
        const reason = [...failed.values()][0] ?? 'Couldn’t update. Try again';
        showToast(v.items.length === 1 ? reason : `${failed.size} items not changed`, {
          tone: 'error',
        });
        return;
      }
      const action = v.action;
      const text = batchText(
        action,
        done.map((d) => d.item),
      );
      const more =
        (failed.size > 0 ? ` · ${failed.size} not changed` : '') +
        (truncated ? ` · ${TRUNCATED_TEXT}` : '');
      // a toast that reports items moved somewhere else also opens them there (decision 3, PR 13)
      const open =
        action.op === 'ready'
          ? readyOpenPath(
              spaceId,
              done.map((d) => d.item),
              action.folders,
            )
          : undefined;
      showToast(`${text}${more}`, {
        open,
        action: {
          label: 'Undo',
          onClick: () => {
            void undoBatch(api, done, action).then((n) => {
              if (n > 0)
                showToast(`Couldn’t undo ${n} ${n === 1 ? 'item' : 'items'}. Try again`, {
                  tone: 'error',
                });
              void refreshStorage(qc, spaceId);
              void refreshItemLinks(
                qc,
                done.map((d) => d.item),
              );
            });
          },
        },
      });
    },
    onError: (_e, _v, ctx) => {
      ctx?.rollback();
      showUpdateFailed();
    },
    onSettled: (_r, _e, v) => {
      void refreshItemLinks(qc, v.items);
      return refreshStorage(qc, spaceId);
    },
  });
}

/** `POST /api/items/:id/kind` of one item (the panel's tabs): the answer goes into the caches. */
export function useChangeKind(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { item: ItemRef; kind: ItemType }) =>
      api.request('POST', `/api/items/${v.item.id}/kind`, {
        body: { kind: v.kind, baseVersion: v.item.version, today: localToday() },
        schema: KindChangeResult,
      }),
    onSuccess: (r, v) => {
      replaceInList(qc, spaceId, v.kind, r.item);
      if (r.warnings.length > 0) showToast(TRUNCATED_TEXT);
    },
    onError: (err) => showToast(reasonText(codeOf(err)), { tone: 'error' }),
    onSettled: () => refreshStorage(qc, spaceId),
  });
}
