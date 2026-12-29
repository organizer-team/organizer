import type { DB } from '@organizer/db';
import {
  EntityParams,
  KindChangeBody,
  KindChangeResult,
  SendBatchBody,
  SendBatchResponse,
  SendBody,
  type SendBatchResult,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { changeKind, sendItem, type ItemMappers } from '../content/kind-change.js';
import { todayOf } from '../content/routines.js';
import { parse, type ItemKind, type RowOf } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { ApiError, mapDbError } from '../errors.js';
import { checkPosition, toDocument, toEvent, toInboxEntry, toTask } from './content.js';
import { currentUser } from './me.js';

const MAPPERS: ItemMappers = {
  document: toDocument,
  task: toTask,
  event: toEvent,
  inbox: toInboxEntry,
};

/** An item row in its kind's API shape. */
export const itemOf = (kind: ItemKind, row: RowOf[ItemKind]): unknown =>
  (MAPPERS[kind] as (row: RowOf[ItemKind]) => unknown)(row);

/** Runs one send-batch entry in its own savepoint: its error becomes `{ error }`, never the whole call. */
async function entry(
  trx: Transaction<DB>,
  fn: () => Promise<SendBatchResult>,
): Promise<SendBatchResult> {
  await sql`savepoint send_batch_entry`.execute(trx);
  try {
    const result = await fn();
    await sql`release savepoint send_batch_entry`.execute(trx);
    return result;
  } catch (err) {
    await sql`rollback to savepoint send_batch_entry`.execute(trx);
    await sql`release savepoint send_batch_entry`.execute(trx);
    const api = err instanceof ApiError ? err : mapDbError(err);
    if (!api) throw err;
    return { error: api.code };
  }
}

/**
 * Type change and Send of any item (capture-classify.md 5.2–5.4; `content/kind-change.ts`): `:id` is
 * any item id, the kind comes from `entities`. Editors and owners (viewer 403, not visible or trashed
 * 404, archived 409 `archived`); one transaction.
 */
export function registerItemRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  app.post('/api/items/:id/kind', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(KindChangeBody, request.body);
    const nowMs = now();
    const today = todayOf(body, nowMs);
    const out = await tx(me.id, (trx) => changeKind(trx, id, body, today, nowMs, MAPPERS));
    return KindChangeResult.parse({
      item: itemOf(out.kind, out.row),
      previousKind: out.previousKind,
      carried: out.carried,
      warnings: out.warnings,
    });
  });

  app.post('/api/items/:id/send', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(SendBody, request.body);
    checkPosition(body.position);
    const out = await tx(me.id, (trx) => sendItem(trx, id, body, MAPPERS));
    return itemOf(out.kind, out.row);
  });

  // Each entry in its own savepoint (CC-04: never all-or-nothing), appended in its home.
  app.post('/api/items/send-batch', async (request) => {
    const me = currentUser(request);
    const body = parse(SendBatchBody, request.body);
    const results = await tx(me.id, async (trx) => {
      const out: SendBatchResult[] = [];
      for (const item of body.items) {
        out.push(
          await entry(trx, async () => {
            const sent = await sendItem(trx, item.id, item, MAPPERS);
            return { ok: true, item: itemOf(sent.kind, sent.row) as never };
          }),
        );
      }
      return out;
    });
    return SendBatchResponse.parse({ results });
  });
}
