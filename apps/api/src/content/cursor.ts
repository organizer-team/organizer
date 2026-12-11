import type { z } from 'zod';
import { invalidRequest } from '../errors.js';

/** Opaque list cursor: base64url of the JSON array of the last item's sort key. */
export function encodeCursor(key: readonly unknown[]): string {
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

/** Decodes a cursor and checks it against `schema`; anything malformed is 400 invalid_request. */
export function decodeCursor<S extends z.ZodType>(cursor: string, schema: S): z.infer<S> {
  let value: unknown;
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error('not base64url');
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw invalidRequest();
  }
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest();
  return result.data;
}

/** One page from `limit + 1` fetched rows: the first `limit`, and a cursor if there are more. */
export function toPage<R, T>(
  rows: R[],
  limit: number,
  toItem: (row: R) => T,
  sortKey: (row: R) => readonly unknown[],
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(toItem),
    nextCursor: rows.length > limit && last !== undefined ? encodeCursor(sortKey(last)) : null,
  };
}
