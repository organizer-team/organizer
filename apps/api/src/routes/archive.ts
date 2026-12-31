import type { DB } from '@organizer/db';
import {
  ArchiveAreaResult,
  ArchiveBody,
  ArchiveContainerBody,
  ArchivePage,
  ArchivePreview,
  ArchiveProjectResult,
  ArchiveQuery,
  EntityParams,
  SpaceParams,
  UnarchivedDocument,
  UnarchivedEvent,
  UnarchivedFolder,
  UnarchivedTask,
  type ArchiveEntry,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { archiveContainer, archivePreview, archiveRow, unarchiveRow } from '../content/archive.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { toArea, toFolder, toProject } from '../content/para-map.js';
import {
  firstLineExpr,
  getLive,
  liveFoldersCte,
  parse,
  requireLiveSpace,
  TABLE,
  type ItemKind,
  type Kind,
  type RowOf,
} from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import {
  switchableKindOf,
  toDocument,
  toDocumentMeta,
  toEvent,
  toInboxEntry,
  toTask,
} from './content.js';
import { currentUser } from './me.js';

/**
 * Archive routes (ADR-021, para-model.md c, i.3): archive and unarchive every content kind, the
 * project/area archive dialog (preview, keep / archive / inbox) and the Archive list of a space.
 * Editors and owners archive and unarchive (a viewer 403); anything not visible is 404. The database
 * keeps archived objects read only (409 archived).
 */

/** A UTC timestamp with microseconds (fixed width) and the id. */
const TimeCursor = z.tuple([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  z.uuid(),
]);

const utcText = (col: RawBuilder<unknown>) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const iso = (v: Date | string) => new Date(v).toISOString();

export function registerArchiveRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  // Items and folders: archive `{ baseVersion }` → the object.
  const simple = [
    ['document', 'documents', toDocument],
    ['task', 'tasks', toTask],
    ['event', 'events', toEvent],
    ['inbox', 'inbox-entries', toInboxEntry],
    ['folder', 'folders', toFolder],
  ] as const;
  for (const [kind, path, toApi] of simple) {
    const map = toApi as (row: RowOf[ItemKind | 'folder']) => unknown;
    app.post(`/api/${path}/:id/archive`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const { baseVersion } = parse(ArchiveBody, request.body);
      if (kind === 'document') {
        return toDocumentMeta(
          await tx(me.id, async (trx) => {
            const actualKind = await switchableKindOf(trx, id);
            return archiveRow(
              trx,
              actualKind,
              id,
              baseVersion,
              toDocumentMeta as (r: RowOf[typeof actualKind]) => unknown,
            );
          }),
        );
      }
      return map(await tx(me.id, (trx) => archiveRow(trx, kind, id, baseVersion, map)));
    });
  }

  // Projects and areas: the archive dialog.
  const containers = [
    ['project', 'projects', toProject, ArchiveProjectResult],
    ['area', 'areas', toArea, ArchiveAreaResult],
  ] as const;
  for (const [kind, path, toApi, Result] of containers) {
    const map = toApi as (row: RowOf['project' | 'area']) => unknown;
    app.get(`/api/${path}/:id/archive-preview`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const counts = await tx(me.id, async (trx) => {
        await getLive(trx, kind, id);
        return archivePreview(trx, kind, id);
      });
      return ArchivePreview.parse(counts);
    });
    app.post(`/api/${path}/:id/archive`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const body = parse(ArchiveContainerBody, request.body);
      const result = await tx(me.id, (trx) =>
        archiveContainer(trx, kind, id, body.baseVersion, body.linkedItems, map),
      );
      return Result.parse({
        object: map(result.row),
        affected: result.affected,
        shared: result.shared,
      });
    });
  }

  // Unarchive (c.4), every kind; items may answer `movedToInbox: true`.
  const all = [
    ['project', 'projects', toProject, null],
    ['area', 'areas', toArea, null],
    ['folder', 'folders', toFolder, UnarchivedFolder],
    ['document', 'documents', toDocument, UnarchivedDocument],
    ['task', 'tasks', toTask, UnarchivedTask],
    ['event', 'events', toEvent, UnarchivedEvent],
    // inbox entries never move (always the Inbox)
    ['inbox', 'inbox-entries', toInboxEntry, null],
  ] as const;
  for (const [kind, path, toApi, Unarchived] of all) {
    const map = toApi as (row: RowOf[Kind]) => unknown;
    app.post(`/api/${path}/:id/unarchive`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      if (kind === 'document') {
        const { row, movedToInbox, movedToRoot } = await tx(me.id, async (trx) => {
          const actualKind = await switchableKindOf(trx, id);
          return unarchiveRow(trx, actualKind, id);
        });
        return UnarchivedDocument.parse({
          ...toDocumentMeta(row),
          ...(movedToInbox ? { movedToInbox: true } : {}),
          ...(movedToRoot ? { movedToRoot: true } : {}),
        });
      }
      const { row, movedToInbox, movedToRoot } = await tx(me.id, (trx) =>
        unarchiveRow(trx, kind, id),
      );
      const object = map(row) as object;
      if (Unarchived === null) return object;
      return Unarchived.parse({
        ...object,
        ...(movedToInbox ? { movedToInbox: true } : {}),
        ...(movedToRoot ? { movedToRoot: true } : {}),
      });
    });
  }

  // The Archive of a space (PA-12): rows whose own archived_at is set and that are not in the trash
  // (themselves, under a trashed folder or in a trashed space), newest first (archived_at desc, id).
  // `section`: inbox (items in the Inbox), projects, areas, resources (folders and documents in
  // Resources), tasks (tasks in Tasks), calendar (events in the Calendar).
  app.get('/api/spaces/:id/archive', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(ArchiveQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, TimeCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const notTrashedUnder = (col: string) =>
        sql`(${sql.ref(col)} is null or ${sql.ref(col)} in (select id from folder_flags where not trashed))`;
      const part = (kind: Kind, extra: RawBuilder<unknown>) => {
        const isItem =
          kind === 'document' || kind === 'task' || kind === 'event' || kind === 'inbox';
        return sql`
          select ${kind}::text as type, t.id, ${isItem ? sql`e.title` : sql`t.title`} as title,
                 t.archived_at as at, t.archived_by,
                 ${utcText(sql`t.archived_at`)} as at_text,
                 ${kind === 'project' || kind === 'task' ? sql`t.status::text` : sql`null::text`} as status,
                 ${kind === 'event' ? sql`t.start_at` : sql`null::timestamptz`} as starts_at,
                 ${kind === 'event' ? sql`t.all_day` : sql`null::boolean`} as all_day,
                 ${kind === 'event' ? sql`t.start_date::text` : sql`null::text`} as start_date,
                 ${kind === 'inbox' ? firstLineExpr('e') : sql`null::text`} as first_line
            from ${sql.table(TABLE[kind])} t
            ${isItem ? sql`join entities e on e.id = t.id` : sql``}
           where t.space_id = ${id} and t.archived_at is not null and t.deleted_at is null and ${extra}`;
      };
      // sections: an item's home (0008, as list_trash / trash_section); the Inbox holds every item
      // kind, Resources folders and documents, Tasks only tasks, the Calendar only events
      const inHome = (kind: ItemKind, home: string) =>
        part(kind, sql`t.home = ${home}::item_home and ${notTrashedUnder('t.folder_id')}`);
      const parts: RawBuilder<unknown>[] = [];
      const want = (s: string) => q.section === undefined || q.section === s;
      if (want('inbox'))
        parts.push(
          ...(['document', 'task', 'event', 'inbox'] as const).map((k) => inHome(k, 'inbox')),
        );
      if (want('projects')) parts.push(part('project', sql`true`));
      if (want('areas')) parts.push(part('area', sql`true`));
      if (want('resources')) {
        parts.push(part('folder', notTrashedUnder('t.parent_id')), inHome('document', 'resources'));
      }
      if (want('tasks')) parts.push(inHome('task', 'tasks'));
      if (want('calendar')) parts.push(inHome('event', 'calendar'));
      const { rows } = await sql<{
        type: ArchiveEntry['type'];
        id: string;
        title: string;
        at: Date;
        archived_by: string | null;
        at_text: string;
        status: string | null;
        starts_at: Date | null;
        all_day: boolean | null;
        start_date: string | null;
        first_line: string | null;
      }>`
        ${liveFoldersCte(id)}
        select x.* from (${sql.join(parts, sql` union all `)}) x
         where true
           ${q.q === undefined ? sql`` : sql`and strpos(lower(x.title), lower(${q.q})) > 0`}
           ${
             after === undefined
               ? sql``
               : sql`and (x.at < ${after[0]}::timestamptz
                      or (x.at = ${after[0]}::timestamptz and x.id > ${after[1]}::uuid))`
           }
         order by x.at desc, x.id
         limit ${q.limit + 1}`.execute(trx);
      // items linked by the page's projects and areas that are not in the trash (archived ones
      // count too: archiving a container with linkedItems=archive archives them; one more query)
      const owners = rows.filter((r) => r.type === 'project' || r.type === 'area');
      const linkCounts = new Map<string, number>();
      if (owners.length > 0) {
        const projectIds = owners.filter((r) => r.type === 'project').map((r) => r.id);
        const areaIds = owners.filter((r) => r.type === 'area').map((r) => r.id);
        const countPart = (kind: ItemKind) => sql`
          select coalesce(l.project_id, l.area_id) as owner
            from item_links l join ${sql.table(TABLE[kind])} t on t.id = l.item_id
           where (l.project_id = any(${projectIds}::uuid[]) or l.area_id = any(${areaIds}::uuid[]))
             and t.deleted_at is null
             and (t.folder_id is null or t.folder_id in (select id from folder_flags where not trashed))`;
        const { rows: counted } = await sql<{ owner: string; n: number }>`
          ${liveFoldersCte(id)}
          select x.owner, count(*)::int as n from (${sql.join(
            (['document', 'task', 'event', 'inbox'] as const).map(countPart),
            sql` union all `,
          )}) x group by x.owner`.execute(trx);
        for (const c of counted) linkCounts.set(c.owner, c.n);
      }
      return rows.map((r) => ({ ...r, link_count: linkCounts.get(r.id) ?? 0 }));
    });
    return ArchivePage.parse(
      toPage(
        rows,
        q.limit,
        (r) => ({
          type: r.type,
          id: r.id,
          title: r.title,
          archivedAt: iso(r.at),
          archivedBy: r.archived_by,
          ...(r.type === 'project' ? { status: r.status } : {}),
          ...(r.type === 'project' || r.type === 'area' ? { linkCount: r.link_count } : {}),
          ...(r.type === 'task' ? { done: r.status === 'done' } : {}),
          ...(r.type === 'event' && r.starts_at !== null
            ? { startsAt: iso(r.starts_at), allDay: r.all_day === true, startDate: r.start_date }
            : {}),
          ...(r.type === 'inbox' ? { firstLine: r.first_line ?? '' } : {}),
        }),
        (r) => [r.at_text, r.id],
      ),
    );
  });
}
