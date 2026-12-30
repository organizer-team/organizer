import type { DB } from '@organizer/db';
import {
  AreaTrashPreview,
  DeleteSpaceForeverBody,
  DocumentTrashPreview,
  EmptyTrashResult,
  EntityParams,
  EventTrashPreview,
  FolderTrashPreview,
  InboxEntryTrashPreview,
  ProjectTrashPreview,
  SpaceParams,
  TaskTrashPreview,
  TrashPage,
  TrashQuery,
  type TrashItem,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { decodeCursor, toPage } from '../content/cursor.js';
import { toArea, toFolder, toProject } from '../content/para-map.js';
import {
  firstLineExpr,
  isItemKind,
  ITEM_KINDS,
  parse,
  requireLiveSpace,
  TABLE,
  type ItemKind,
  type Kind,
  type RowOf,
} from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { notFound } from '../errors.js';
import { toDocument, toEvent, toInboxEntry, toTask } from './content.js';
import { currentUser } from './me.js';

/**
 * Trash routes (ADR-024, para-model.md d, i.4). Any member lists the trash of a space and previews its
 * entries (read only); restore is the common `POST /api/<kind>/:id/restore` (content.ts). Only owners
 * delete forever and empty the trash (`delete_forever`, `empty_trash`, `delete_space_forever`, security
 * definer, owner checks in the database: 404 not a member, 403 not an owner, 409 not_in_trash).
 * Deleting forever is not undoable: the revisions and the link log go with the object (D31).
 */

/** A UTC timestamp with microseconds (fixed width) and the id. */
const TimeCursor = z.tuple([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  z.uuid(),
]);

const utcText = (col: RawBuilder<unknown>) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const iso = (v: Date | string) => new Date(v).toISOString();

interface TrashRow {
  entity_type: TrashItem['type'];
  id: string;
  title: string;
  deleted_at: Date;
  deleted_by: string | null;
  purge_at: Date;
  items_inside: number | null;
  first_line: string | null;
  at_text: string;
}

/** A link of a previewed project or area: the other end exists (not trashed); `archived` greyed. */
interface PreviewLinkRow {
  link_id: string;
  position: string;
  other: string | null;
  type: string;
  id: string;
  title: string;
  status: string | null;
  archived: boolean;
  first_line?: string | null;
}

const toPreviewLink = (r: PreviewLinkRow) => ({
  linkId: r.link_id,
  position: r.position,
  ...(r.other === null ? {} : { otherPosition: r.other }),
  type: r.type,
  id: r.id,
  title: r.title,
  ...(r.status === null ? {} : { status: r.status }),
  ...(r.type === 'inbox' ? { firstLine: r.first_line ?? '' } : {}),
  archived: r.archived,
});

/** Items linked by a project or area whose item is not trashed (itself, its folder chain), in order. */
async function previewItems(
  trx: Transaction<DB>,
  ownerCol: 'project_id' | 'area_id',
  ownerId: string,
): Promise<PreviewLinkRow[]> {
  const part = (kind: ItemKind) => sql`
    select l.id as link_id, l.position, null::text as other, ${kind}::text as type, t.id, e.title,
           null::text as status, item_state(${kind}::entity_type, t.id) = 'archived' as archived,
           ${kind === 'inbox' ? firstLineExpr('e') : sql`null::text`} as first_line
      from item_links l
      join ${sql.table(TABLE[kind])} t on t.id = l.item_id
      join entities e on e.id = t.id
     where ${sql.ref(`l.${ownerCol}`)} = ${ownerId}
       and coalesce(item_state(${kind}::entity_type, t.id) in ('live', 'archived'), false)`;
  const { rows } = await sql<PreviewLinkRow>`
    select x.* from (${sql.join(
      ITEM_KINDS.map((k) => part(k)),
      sql` union all `,
    )}) x
    order by x.position collate "C", x.link_id`.execute(trx);
  return rows;
}

/** A row whose own `deleted_at` is set, in a live space the user is a member of; else 404. */
async function getTrashed<K extends Kind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
): Promise<RowOf[K] & { _purge_at: Date }> {
  const { rows } = isItemKind(kind)
    ? await sql<RowOf[K] & { _purge_at: Date }>`
        select t.*, e.title, e.description, t.deleted_at + interval '30 days' as "_purge_at"
          from ${sql.table(TABLE[kind])} t
          join entities e on e.id = t.id
         where t.id = ${id} and t.deleted_at is not null`.execute(trx)
    : await sql<RowOf[K] & { _purge_at: Date }>`
        select t.*, t.deleted_at + interval '30 days' as "_purge_at" from ${sql.table(TABLE[kind])} t
         where t.id = ${id} and t.deleted_at is not null`.execute(trx);
  const row = rows[0];
  if (!row) throw notFound();
  await requireLiveSpace(trx, row.space_id);
  return row;
}

export function registerTrashRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  // The trash of a space (TR-01; any member, viewers read only): entries with their own deleted_at,
  // by section, title search, newest first (deleted_at desc, id).
  app.get('/api/spaces/:id/trash', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(TrashQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, TimeCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      // itemsInside only for the rows of this page (trash_items_inside walks a folder's subtree)
      const { rows } = await sql<TrashRow>`
        select p.*, case when p.entity_type = 'folder' then trash_items_inside(p.id) end as items_inside,
               (select ${firstLineExpr('e')} from entities e
                 where p.entity_type = 'inbox' and e.id = p.id) as first_line
          from (select x.entity_type, x.id, x.title, x.deleted_at, x.deleted_by, x.purge_at,
                       ${utcText(sql`x.deleted_at`)} as at_text
                  from list_trash(${id}, ${q.section ?? null}::text, ${q.q ?? null}::text) x
                 where true
                   ${
                     after === undefined
                       ? sql``
                       : sql`and (x.deleted_at < ${after[0]}::timestamptz
                              or (x.deleted_at = ${after[0]}::timestamptz and x.id > ${after[1]}::uuid))`
                   }
                 order by x.deleted_at desc, x.id
                 limit ${q.limit + 1}) p
         order by p.deleted_at desc, p.id`.execute(trx);
      return rows;
    });
    return TrashPage.parse(
      toPage(
        rows,
        q.limit,
        (r) => ({
          type: r.entity_type,
          id: r.id,
          title: r.title,
          deletedAt: iso(r.deleted_at),
          deletedBy: r.deleted_by,
          purgeAt: iso(r.purge_at),
          ...(r.items_inside === null ? {} : { itemsInside: r.items_inside }),
          ...(r.entity_type === 'inbox' ? { firstLine: r.first_line ?? '' } : {}),
        }),
        (r) => [r.at_text, r.id],
      ),
    );
  });

  const routes = [
    ['project', 'projects', toProject, ProjectTrashPreview],
    ['area', 'areas', toArea, AreaTrashPreview],
    ['folder', 'folders', toFolder, FolderTrashPreview],
    ['document', 'documents', toDocument, DocumentTrashPreview],
    ['task', 'tasks', toTask, TaskTrashPreview],
    ['event', 'events', toEvent, EventTrashPreview],
    ['inbox', 'inbox-entries', toInboxEntry, InboxEntryTrashPreview],
  ] as const;
  for (const [kind, path, toApi, Preview] of routes) {
    const map = toApi as (row: RowOf[Kind]) => unknown;

    // Preview (TR-02; any member): the object, its trash info; documents their stored block tree (no
    // collab session), projects and areas their links to ends that are not in the trash.
    app.get(`/api/trash/${path}/:id`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const result = await tx(me.id, async (trx) => {
        const row = await getTrashed(trx, kind, id);
        let extra: Record<string, unknown> = {};
        if (kind === 'document') {
          extra = { content: (row as RowOf['document']).content };
        } else if (kind === 'project') {
          const { rows: areas } = await sql<PreviewLinkRow>`
            select pa.id as link_id, pa.project_position as position, pa.area_position as other,
                   'area' as type, t.id, t.title, null::text as status, t.archived_at is not null as archived
              from project_areas pa join areas t on t.id = pa.area_id
             where pa.project_id = ${id} and t.deleted_at is null
             order by pa.project_position, pa.id`.execute(trx);
          const items = await previewItems(trx, 'project_id', id);
          extra = { links: { areas: areas.map(toPreviewLink), items: items.map(toPreviewLink) } };
        } else if (kind === 'area') {
          const { rows: projects } = await sql<PreviewLinkRow>`
            select pa.id as link_id, pa.area_position as position, pa.project_position as other,
                   'project' as type, t.id, t.title, t.status::text as status,
                   t.archived_at is not null as archived
              from project_areas pa join projects t on t.id = pa.project_id
             where pa.area_id = ${id} and t.deleted_at is null
             order by pa.area_position, pa.id`.execute(trx);
          const items = await previewItems(trx, 'area_id', id);
          extra = {
            links: { projects: projects.map(toPreviewLink), items: items.map(toPreviewLink) },
          };
        }
        return { row, extra };
      });
      const { row, extra } = result;
      return Preview.parse({
        ...(map(row) as object),
        deletedAt: iso(row.deleted_at!),
        deletedBy: row.deleted_by,
        purgeAt: iso(row._purge_at),
        ...extra,
      });
    });

    // Delete forever (TR-06; owner): not undoable.
    app.delete(`/api/trash/${path}/:id`, async (request, reply) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      await tx(me.id, (trx) =>
        sql`select delete_forever(${kind}::entity_type, ${id}::uuid)`.execute(trx),
      );
      return reply.code(204).send();
    });
  }

  // Empty the trash (TR-06; owner): the entries restored meanwhile are skipped and returned.
  app.post('/api/spaces/:id/trash/empty', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const { rows } = await sql<{ deleted: number; skipped: unknown }>`
        select deleted, skipped from empty_trash(${id})`.execute(trx);
      return rows[0]!;
    });
    return EmptyTrashResult.parse({ deleted: row.deleted, skipped: row.skipped });
  });

  // Delete a trashed space forever (TR-04; owner; the name typed exactly). The one space route
  // besides restore that reaches a trashed space.
  app.post('/api/spaces/:id/delete-forever', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const { confirmName } = parse(DeleteSpaceForeverBody, request.body);
    await tx(me.id, (trx) =>
      sql`select delete_space_forever(${id}::uuid, ${confirmName}::text)`.execute(trx),
    );
    return reply.code(204).send();
  });
}
