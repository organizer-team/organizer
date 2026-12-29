import type { DB } from '@organizer/db';
import {
  EntityParams,
  EscalateBody,
  EscalateResult,
  KindBatchBody,
  KindBatchResponse,
  KindChangeBody,
  ListQuery,
  RevisionParams,
  KindChangeResult,
  SendBatchBody,
  SendBatchResponse,
  SendBody,
  type KindBatchResult,
  type SendBatchResult,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { decodeCursor } from '../content/cursor.js';
import { getRevision, listRevisions } from '../content/history.js';
import {
  changeKind,
  itemKindOf,
  lockEditable,
  sendItem,
  type ItemMappers,
} from '../content/kind-change.js';
import { addLink, toLink } from '../content/links.js';
import { toArea, toProject } from '../content/para-map.js';
import { todayOf } from '../content/routines.js';
import { getLive, parse, type ItemKind, type RowOf } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { ApiError, invalidRequest, mapDbError } from '../errors.js';
import {
  checkPosition,
  itemRevisionDetail,
  itemRevisionsPage,
  VersionCursor,
  toDocument,
  toEvent,
  toInboxEntry,
  toTask,
} from './content.js';
import { currentUser } from './me.js';
import { createArea, createProject } from './para.js';

const MAPPERS: ItemMappers = {
  document: toDocument,
  task: toTask,
  event: toEvent,
  inbox: toInboxEntry,
};

/** An item row in its kind's API shape. */
export const itemOf = (kind: ItemKind, row: RowOf[ItemKind]): unknown =>
  (MAPPERS[kind] as (row: RowOf[ItemKind]) => unknown)(row);

/**
 * Runs one batch entry (send-batch, kind-batch) in its own savepoint: its error becomes `{ error }`
 * (plus `current` of a conflict), never the whole call.
 */
async function entry<R extends SendBatchResult | KindBatchResult>(
  trx: Transaction<DB>,
  fn: () => Promise<R>,
): Promise<R | { error: string; current?: unknown }> {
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
    return 'current' in api.extra
      ? { error: api.code, current: api.extra.current }
      : { error: api.code };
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
      const out: (SendBatchResult | { error: string; current?: unknown })[] = [];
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

  // Batch type change (CC-04): each entry in its own savepoint, the single route's rules, no `fields`.
  app.post('/api/items/kind-batch', async (request) => {
    const me = currentUser(request);
    const body = parse(KindBatchBody, request.body);
    const nowMs = now();
    const today = todayOf(body, nowMs);
    const results = await tx(me.id, async (trx) => {
      const out: (KindBatchResult | { error: string; current?: unknown })[] = [];
      for (const item of body.items) {
        out.push(
          await entry(trx, async () => {
            const changed = await changeKind(
              trx,
              item.id,
              { kind: item.kind, baseVersion: item.baseVersion },
              today,
              nowMs,
              MAPPERS,
            );
            return {
              ok: true as const,
              item: itemOf(changed.kind, changed.row) as never,
              previousKind: changed.previousKind,
              carried: changed.carried,
              warnings: changed.warnings,
            };
          }),
        );
      }
      return out;
    });
    return KindBatchResponse.parse({ results });
  });

  // History across kinds (capture-classify.md 7): the aliases of `GET /api/<kind>/:id/revisions[/:version]`
  // with the kind from `entities` (any member; not visible or trashed 404).
  app.get('/api/items/:id/revisions', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const q = parse(ListQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, VersionCursor);
    const rows = await tx(me.id, async (trx) => {
      await getLive(trx, await itemKindOf(trx, id), id);
      return listRevisions(trx, null, id, after?.[0], q.limit + 1);
    });
    return itemRevisionsPage(rows, q.limit);
  });

  app.get('/api/items/:id/revisions/:version', async (request) => {
    const me = currentUser(request);
    const { id, version } = parse(RevisionParams, request.params);
    const rev = await tx(me.id, async (trx) => {
      await getLive(trx, await itemKindOf(trx, id), id);
      return getRevision(trx, null, id, version);
    });
    return itemRevisionDetail(rev);
  });

  // Escalate (capture-classify.md 5.5, ADR-032): a new project or area linked to the item, one
  // transaction (any failure creates nothing). An inbox entry first becomes a document (the type change
  // of 5.2 with its carry-over; `baseVersion` required); other kinds keep kind, id, home and content.
  app.post('/api/items/:id/escalate', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(EscalateBody, request.body);
    const nowMs = now();
    const out = await tx(me.id, async (trx) => {
      const kind = await itemKindOf(trx, id);
      // 404 not visible or trashed, 403 a viewer, 409 archived (itself or its folder chain), before
      // the 400 of a missing baseVersion; changeKind locks the same row again (a no-op in this
      // transaction)
      let row = (await lockEditable(trx, kind, id)) as RowOf[ItemKind];
      let itemKind: ItemKind = kind;
      if (kind === 'inbox') {
        if (body.baseVersion === undefined) throw invalidRequest();
        const changed = await changeKind(
          trx,
          id,
          { kind: 'document', baseVersion: body.baseVersion },
          todayOf({}, nowMs),
          nowMs,
          MAPPERS,
        );
        row = changed.row;
        itemKind = changed.kind;
      }
      const common = {
        spaceId: row.space_id,
        title: body.title,
        ...(body.description === undefined ? {} : { description: body.description }),
      };
      let container: { project: unknown } | { area: unknown };
      let ownerId: string;
      if (body.to === 'project') {
        const project = await createProject(trx, {
          ...common,
          ...(body.deadline === undefined ? {} : { deadline: body.deadline }),
          ...(body.areaIds === undefined ? {} : { areaIds: body.areaIds }),
        });
        container = { project: toProject(project) };
        ownerId = project.id;
      } else {
        const area = await createArea(trx, common);
        container = { area: toArea(area) };
        ownerId = area.id;
      }
      const link = toLink(
        await addLink(trx, { type: body.to, id: ownerId }, { type: itemKind, id }),
      );
      return { ...container, link, item: itemOf(itemKind, row) };
    });
    return reply.code(201).send(EscalateResult.parse(out));
  });
}
