import type { InfiniteData, QueryClient, QueryKey } from '@tanstack/react-query';

/** One page of a cursor list. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type Snapshot = [QueryKey, unknown][];

/**
 * Optimistic change of cached data (decision 6): cancels running fetches of the queries under
 * `prefixes`, keeps their data and applies `apply`. Returns the rollback.
 */
export async function applyOptimistic(
  qc: QueryClient,
  prefixes: QueryKey[],
  apply: () => void,
): Promise<() => void> {
  await Promise.all(prefixes.map((queryKey) => qc.cancelQueries({ queryKey })));
  const snapshot: Snapshot = prefixes.flatMap((queryKey) => qc.getQueriesData({ queryKey }));
  apply();
  return () => {
    for (const [key, data] of snapshot) qc.setQueryData(key, data);
  };
}

/** Rewrites the items of every cached cursor list under `prefix`, keeping the page sizes. */
export function updateListItems<T>(
  qc: QueryClient,
  prefix: QueryKey,
  update: (items: T[]) => T[],
): void {
  qc.setQueriesData<InfiniteData<Page<T>>>({ queryKey: prefix }, (data) => {
    if (!data || !Array.isArray(data.pages)) return data;
    const all = update(data.pages.flatMap((p) => p.items));
    let offset = 0;
    const pages = data.pages.map((p, i) => {
      const size = i === data.pages.length - 1 ? all.length - offset : p.items.length;
      const items = all.slice(offset, offset + Math.max(size, 0));
      offset += items.length;
      return { ...p, items };
    });
    return { ...data, pages };
  });
}

/** Removes the item from every cached list under `prefix`. */
export function removeFromLists<T extends { id: string }>(
  qc: QueryClient,
  prefix: QueryKey,
  id: string,
): void {
  updateListItems<T>(qc, prefix, (items) => items.filter((i) => i.id !== id));
}

/**
 * The smallest version of the object among the cached copies (single objects `{ id, version }` and
 * items of cursor lists), or null when none is cached. A live event whose version is not above it is
 * already shown (own edit) and is skipped (no flicker).
 */
export function cachedVersion(
  qc: QueryClient,
  id: string,
  /** Only the queries under these keys (those a live event would refresh). */
  prefixes?: QueryKey[],
): number | null {
  let min: number | null = null;
  const see = (v: unknown) => {
    if (typeof v !== 'object' || v === null) return;
    const o = v as { id?: unknown; version?: unknown };
    if (o.id === id && typeof o.version === 'number')
      min = min === null ? o.version : Math.min(min, o.version);
  };
  const queries = prefixes
    ? [...new Set(prefixes.flatMap((queryKey) => qc.getQueryCache().findAll({ queryKey })))]
    : qc.getQueryCache().getAll();
  for (const q of queries) {
    const data = q.state.data as unknown;
    if (typeof data !== 'object' || data === null) continue;
    see(data);
    const pages = (data as { pages?: unknown }).pages;
    if (Array.isArray(pages))
      for (const p of pages) {
        const items = (p as { items?: unknown }).items;
        if (Array.isArray(items)) items.forEach(see);
      }
    const items = (data as { items?: unknown }).items;
    if (Array.isArray(items)) items.forEach(see);
  }
  return min;
}

/**
 * Entities with a quick action in flight whose mutation key cannot name them (one hook, many rows):
 * live events for them are skipped until it settles (no flicker of the optimistic state).
 */
const pending = new Map<string, number>();
const pendingKey = (kind: string, id: string) => `${kind}:${id}`;
export function markPending(kind: string, id: string): () => void {
  const k = pendingKey(kind, id);
  pending.set(k, (pending.get(k) ?? 0) + 1);
  return () => {
    const n = (pending.get(k) ?? 1) - 1;
    if (n <= 0) pending.delete(k);
    else pending.set(k, n);
  };
}
export function isPending(kind: string, id: string): boolean {
  return pending.has(pendingKey(kind, id));
}
