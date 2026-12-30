import type { DB } from '@organizer/db';
import {
  AreasPage,
  AreasQuery,
  CountsQuery,
  CountsResponse,
  CreateAreaBody,
  CreateFolderBody,
  CreateProjectBody,
  EntityParams,
  FoldersResponse,
  InboxPage,
  ListQuery,
  MoveFolderBody,
  ProjectStatusBody,
  ProjectsPage,
  ProjectsQuery,
  ReorderBody,
  ResourcesPage,
  ResourcesQuery,
  SpaceParams,
  UpdateAreaBody,
  UpdateFolderBody,
  UpdateProjectBody,
  type ItemType,
  type TaskListLink,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { decodeCursor, toPage } from '../content/cursor.js';
import { apiFields } from '../content/history.js';
import { localDay } from '../content/agenda-days.js';
import { listAreas, listProjects } from '../content/para-lists.js';
import { PARA_FIELD_COLUMNS, toArea, toFolder, toProject } from '../content/para-map.js';
import { positionAfter } from '../content/position.js';
import {
  activeInList,
  appendInList,
  appendToShorter,
  appendInResources,
  getActive,
  getLive,
  ITEM_KINDS,
  liveFoldersCte,
  lockLive,
  parse,
  patchRow,
  requireLiveSpace,
  requireTargetFolder,
  TABLE,
  type ItemKind,
  type RowOf,
} from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { ApiError, crossSpace, editConflict, forbidden, notFound } from '../errors.js';
import { checkPosition, toDocument, toEvent, toInboxEntry, toTask } from './content.js';
import { currentUser } from './me.js';

/**
 * PARA routes (ADR-019, para-model.md i.1): projects, areas, folders (create, PATCH, moves, project
 * complete and reopen) and the space lists Inbox, Resources, folder tree, projects, areas and counts.
 * GET by id, DELETE, restore and history of these kinds are the common routes in `content.ts`.
 * Visibility and write permission come from RLS (404 invisible, 403 not allowed); every list shows
 * only active rows (`activeInList`: not trashed, no trashed folder above).
 */

const PosCursor = z.tuple([z.string(), z.uuid()]);
/** Inbox and completed projects: a UTC timestamp with microseconds (as `utcText`) and the id. */
const TimeCursor = z.tuple([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  z.uuid(),
]);

/** SQL: a timestamptz as fixed-width UTC text with microseconds (exact cursor, sortable as text). */
const utcText = (col: RawBuilder<unknown>) =>
  sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

const ITEM_MAP = {
  document: toDocument,
  task: toTask,
  event: toEvent,
  inbox: toInboxEntry,
} as const;

/** Loads items of mixed kinds by id and maps them in the given order, each with its `type`. */
async function loadTyped(
  trx: Transaction<DB>,
  refs: readonly { type: ItemType; id: string }[],
): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const kind of ITEM_KINDS) {
    const ids = refs.filter((r) => r.type === kind).map((r) => r.id);
    if (ids.length === 0) continue;
    const { rows } = await sql<RowOf[ItemKind]>`
      select t.*, e.title, e.description from ${sql.table(TABLE[kind])} t
        join entities e on e.id = t.id
       where t.id = any(${ids}::uuid[])`.execute(trx);
    const map = ITEM_MAP[kind] as (r: RowOf[ItemKind]) => object;
    for (const r of rows) out.set(r.id, { ...map(r), type: kind });
  }
  return out;
}

/**
 * Project status change (complete or reopen) with `baseVersion`: above the current version 422,
 * below it 409 conflict (the API fields changed since, or `version`). Already in that status: no-op.
 * Reopen appends the project at the end of the Active list (PA-10 c2).
 */
async function setProjectStatus(
  trx: Transaction<DB>,
  id: string,
  baseVersion: number,
  status: 'active' | 'completed',
): Promise<RowOf['project']> {
  const row = await lockLive(trx, 'project', id);
  if (baseVersion > row.version) throw new ApiError(422, 'invalid_request');
  if (baseVersion < row.version) {
    const { rows } = await sql<{ f: string[] }>`
      select changed_fields_since(${id}, ${baseVersion}) as f`.execute(trx);
    const fields = apiFields('project', rows[0]?.f ?? []);
    throw editConflict(toProject(row), fields.length > 0 ? fields : ['version']);
  }
  if (row.status === status) return row;
  // reopen appends to the shorter card column (0011)
  const place =
    status === 'active'
      ? await appendToShorter(trx, 'project', row.space_id)
      : { column: row.column, position: row.position };
  const { rows } = await sql<RowOf['project']>`
    update projects
       set status = ${status}::project_status,
           completed_at = ${status === 'completed' ? sql`now()` : sql`null`},
           position = ${place.position},
           "column" = ${place.column}
     where id = ${id} returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  return rows[0];
}

/**
 * `POST /api/projects` in the caller's transaction (also escalate, capture-classify.md 5.5): appended
 * to Active; `areaIds` linked in the same transaction (an invisible or trashed area 404, another
 * space's 422 cross_space).
 */
export async function createProject(trx: Transaction<DB>, body: CreateProjectBody) {
  await requireLiveSpace(trx, body.spaceId);
  // Areas: visible and not trashed (404), of this space (422 cross_space).
  for (const areaId of body.areaIds ?? []) {
    const area = await getLive(trx, 'area', areaId);
    if (area.space_id !== body.spaceId) throw crossSpace();
  }
  const project = await trx
    .insertInto('projects')
    .values({
      space_id: body.spaceId,
      title: body.title,
      description: body.description ?? '',
      deadline: body.deadline ?? null,
      ...(await appendToShorter(trx, 'project', body.spaceId)),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
  // PA-03: link the project to its areas in the same transaction. The project's chips keep the
  // order of areaIds; on each area's side the project is appended.
  let projectPosition: string | null = null;
  for (const areaId of body.areaIds ?? []) {
    projectPosition = positionAfter(projectPosition);
    const { rows } = await sql<{ p: string | null }>`
        select max(area_position) filter (where is_valid_position(area_position)) as p
          from project_areas where area_id = ${areaId}`.execute(trx);
    let areaPosition: string;
    try {
      areaPosition = positionAfter(rows[0]?.p ?? null);
    } catch {
      areaPosition = positionAfter(null);
    }
    await trx
      .insertInto('project_areas')
      .values({
        space_id: body.spaceId,
        project_id: project.id,
        area_id: areaId,
        project_position: projectPosition,
        area_position: areaPosition,
      })
      .execute();
  }
  return project;
}

/** `POST /api/areas` in the caller's transaction (also escalate): appended to the areas. */
export async function createArea(trx: Transaction<DB>, body: CreateAreaBody) {
  await requireLiveSpace(trx, body.spaceId);
  return trx
    .insertInto('areas')
    .values({
      space_id: body.spaceId,
      title: body.title,
      description: body.description ?? '',
      ...(await appendToShorter(trx, 'area', body.spaceId)),
    })
    .returningAll()
    .executeTakeFirstOrThrow();
}

/** `now`: the clock of the list cards' local day (`include`, `tz`; default `Date.now`). */
export function registerParaRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  // ------------------------------------------------------------ projects

  app.post('/api/projects', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateProjectBody, request.body);
    const row = await tx(me.id, (trx) => createProject(trx, body));
    return reply.code(201).send(toProject(row));
  });

  app.patch('/api/projects/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateProjectBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'project', id, body, PARA_FIELD_COLUMNS.project, toProject, async () => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        if (body.description !== undefined) set.description = body.description;
        if (body.deadline !== undefined) set.deadline = body.deadline;
        return set;
      }),
    );
    return toProject(row);
  });

  for (const [op, status] of [
    ['complete', 'completed'],
    ['reopen', 'active'],
  ] as const) {
    app.post(`/api/projects/:id/${op}`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const { baseVersion } = parse(ProjectStatusBody, request.body);
      return toProject(await tx(me.id, (trx) => setProjectStatus(trx, id, baseVersion, status)));
    });
  }

  // Reorder in the Projects (Active only) or Areas list and/or move to the other card column (0011:
  // `column` without `position` appends to that column); no baseVersion, the last write wins. A column
  // change makes no version (meta_changed_fields) but notifies <kind>.updated.
  for (const kind of ['project', 'area'] as const) {
    app.post(`/api/${TABLE[kind]}/:id/move`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const body = parse(ReorderBody, request.body);
      checkPosition(body.position);
      const row = await tx(me.id, async (trx) => {
        const cur = await lockLive(trx, kind, id);
        // a completed project has no manual order (Completed is by completion time)
        if (kind === 'project' && (cur as RowOf['project']).status !== 'active') {
          throw new ApiError(422, 'invalid_request');
        }
        const column = (body.column ?? cur.column) as 0 | 1;
        const position =
          body.position ??
          (column === cur.column
            ? cur.position
            : await appendInList(trx, kind, cur.space_id, column));
        if (cur.position === position && cur.column === column) return cur;
        const { rows } = await sql<RowOf['project'] | RowOf['area']>`
          update ${sql.table(TABLE[kind])} set position = ${position}, "column" = ${column}
           where id = ${id} returning *`.execute(trx);
        if (!rows[0]) throw forbidden();
        return rows[0];
      });
      return kind === 'project' ? toProject(row as RowOf['project']) : toArea(row as RowOf['area']);
    });
  }

  // ------------------------------------------------------------ areas

  app.post('/api/areas', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateAreaBody, request.body);
    const row = await tx(me.id, (trx) => createArea(trx, body));
    return reply.code(201).send(toArea(row));
  });

  app.patch('/api/areas/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateAreaBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'area', id, body, PARA_FIELD_COLUMNS.area, toArea, async () => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        if (body.description !== undefined) set.description = body.description;
        return set;
      }),
    );
    return toArea(row);
  });

  // ------------------------------------------------------------ folders

  app.post('/api/folders', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateFolderBody, request.body);
    checkPosition(body.position);
    const parentId = body.parentId ?? null;
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, body.spaceId);
      if (parentId !== null) await requireTargetFolder(trx, body.spaceId, parentId);
      return trx
        .insertInto('folders')
        .values({
          space_id: body.spaceId,
          parent_id: parentId,
          title: body.title,
          position: body.position ?? (await appendInResources(trx, body.spaceId, parentId)),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    return reply.code(201).send(toFolder(row));
  });

  app.patch('/api/folders/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateFolderBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'folder', id, body, PARA_FIELD_COLUMNS.folder, toFolder, async () => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        return set;
      }),
    );
    return toFolder(row);
  });

  // Move a folder (b.5): another parent (null: the Resources root) and/or a new position. No
  // baseVersion. The database rejects a cycle (422) and more than 20 levels (422 folder_too_deep),
  // under a per-space advisory lock (t4_0lock), so concurrent moves cannot get around either.
  app.post('/api/folders/:id/move', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(MoveFolderBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, async (trx) => {
      const cur = await lockLive(trx, 'folder', id);
      const parentId = body.parentId === undefined ? cur.parent_id : body.parentId;
      const same = parentId === cur.parent_id;
      if (parentId !== null && !same) await requireTargetFolder(trx, cur.space_id, parentId);
      const position =
        body.position ??
        (same ? cur.position : await appendInResources(trx, cur.space_id, parentId));
      if (same && position === cur.position) return cur;
      const { rows } = await sql<RowOf['folder']>`
        update folders set parent_id = ${parentId}::uuid, position = ${position}
         where id = ${id} returning *`.execute(trx);
      if (!rows[0]) throw forbidden();
      return rows[0];
    });
    return toFolder(row);
  });

  // ------------------------------------------------------------ space lists

  // Inbox: documents, tasks, events and inbox entries with home = 'inbox', newest arrival first
  // (home_changed_at desc, then id), paginated.
  app.get('/api/spaces/:id/inbox', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(ListQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, TimeCursor);
    const result = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const part = (kind: ItemKind) => sql`
        select ${kind}::text as type, t.id, t.home_changed_at as at,
               ${utcText(sql`t.home_changed_at`)} as at_text
          from ${sql.table(TABLE[kind])} t
         where t.space_id = ${id} and t.home = 'inbox' and ${activeInList(kind)}`;
      const { rows } = await sql<{ type: ItemType; id: string; at_text: string }>`
        ${liveFoldersCte(id)}
        select x.type, x.id, x.at_text from (
          ${part('document')} union all ${part('task')} union all ${part('event')}
          union all ${part('inbox')}
        ) x
        ${
          after === undefined
            ? sql``
            : sql`where x.at < ${after[0]}::timestamptz
                     or (x.at = ${after[0]}::timestamptz and x.id > ${after[1]}::uuid)`
        }
        order by x.at desc, x.id
        limit ${q.limit + 1}`.execute(trx);
      const shown = rows.slice(0, q.limit);
      return {
        rows,
        loaded: await loadTyped(trx, shown),
        links: await inboxLinksOf(
          trx,
          id,
          shown.map((r) => r.id),
        ),
      };
    });
    return InboxPage.parse(
      toPage(
        result.rows,
        q.limit,
        (r) => {
          const item = result.loaded.get(r.id);
          return item && { ...item, links: result.links.get(r.id) ?? [] };
        },
        (r) => [r.at_text, r.id],
      ),
    );
  });

  app.get('/api/spaces/:id/counts', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const { tz } = parse(CountsQuery, request.query);
    const today = tz === undefined ? undefined : localDay(tz, now()).today;
    const counts = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const openTasks = (cmp: RawBuilder<unknown>) => sql`(select count(*) from tasks t
                 where t.space_id = ${id} and t.status in ('todo', 'in_progress')
                   and t.due_date ${cmp} and ${activeInList('task')})::int`;
      const chips =
        today === undefined
          ? sql``
          : sql`, ${openTasks(sql`< ${today}::date`)} as "tasksOverdue",
                 ${openTasks(sql`= ${today}::date`)} as "tasksToday"`;
      const part = (kind: ItemKind) => sql`
        select count(*) from ${sql.table(TABLE[kind])} t
         where t.space_id = ${id} and t.home = 'inbox' and ${activeInList(kind)}`;
      const { rows } = await sql<{
        inbox: number;
        inboxReady: number;
        projects: number;
        areas: number;
        tasks: number;
      }>`
        ${liveFoldersCte(id)}
        select ((${part('document')}) + (${part('task')}) + (${part('event')})
                + (${part('inbox')}))::int as inbox,
               ((${part('document')}) + (${part('task')}) + (${part('event')}))::int as "inboxReady",
               (select count(*) from projects t
                 where t.space_id = ${id} and t.status = 'active'
                   and ${activeInList('project')})::int as projects,
               (select count(*) from areas t
                 where t.space_id = ${id} and ${activeInList('area')})::int as areas,
               (select count(*) from tasks t
                 where t.space_id = ${id} and t.status in ('todo', 'in_progress')
                   and not (t.home = 'inbox' and t.due_date is null)
                   and ${activeInList('task')})::int as tasks${chips}`.execute(trx);
      return rows[0] ?? { inbox: 0, inboxReady: 0, projects: 0, areas: 0, tasks: 0 };
    });
    return CountsResponse.parse(counts);
  });

  // Resources: the subfolders, documents and (folders only) links of a folder (or the root) in ONE order
  // (tasks and events live in Tasks and the Calendar, 0008)
  // by position, id (b.5, PA-01 c4), paginated. 404 if the folder is not visible, not of this space or not active.
  app.get('/api/spaces/:id/resources', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(ResourcesQuery, request.query);
    const folderId = q.folderId ?? null;
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, PosCursor);
    const result = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      if (folderId !== null) {
        const f = await getActive(trx, 'folder', folderId); // 404 if not visible or not active
        if (f.space_id !== id) throw notFound();
      }
      const part = (kind: ItemKind) => sql`
        select ${kind}::text as type, t.id, t.position, null::uuid as item_id, null::text as link_type
          from ${sql.table(TABLE[kind])} t
         where t.space_id = ${id} and t.home = 'resources'
           and t.folder_id is not distinct from ${folderId}::uuid and ${activeInList(kind)}`;
      // The folder's links to items elsewhere in Resources: shown while the item is active, still in
      // Resources and not directly in this folder (then it is listed as an item; the link stays, hidden,
      // as when its item moves to the Inbox). The root has no links.
      const linkPart = (kind: ItemKind) => sql`
        select 'link'::text as type, l.id, l.position, t.id as item_id, ${kind}::text as link_type
          from item_links l join ${sql.table(TABLE[kind])} t on t.id = l.item_id
         where l.folder_id = ${folderId}::uuid and t.home = 'resources'
           and t.folder_id is distinct from l.folder_id and ${activeInList(kind)}`;
      const { rows } = await sql<{
        type: 'folder' | 'link' | ItemType;
        id: string;
        position: string;
        item_id: string | null;
        link_type: ItemType | null;
      }>`
        ${liveFoldersCte(id)}
        select x.type, x.id, x.position, x.item_id, x.link_type from (
          select 'folder'::text as type, t.id, t.position, null::uuid as item_id,
                 null::text as link_type
            from folders t
           where t.space_id = ${id} and t.parent_id is not distinct from ${folderId}::uuid
             and ${activeInList('folder')}
          union all ${part('document')}
          ${folderId === null ? sql`` : sql`union all ${linkPart('document')}`}
        ) x
        ${
          after === undefined
            ? sql``
            : sql`where (x.position collate "C", x.id) > (${after[0]}::text collate "C", ${after[1]}::uuid)`
        }
        order by x.position collate "C", x.id
        limit ${q.limit + 1}`.execute(trx);
      const page = rows.slice(0, q.limit);
      const loaded = await loadTyped(
        trx,
        page.flatMap((r) =>
          r.type === 'folder'
            ? []
            : r.type === 'link'
              ? [{ type: r.link_type!, id: r.item_id! }]
              : [{ type: r.type, id: r.id }],
        ),
      );
      const folderIds = page.filter((r) => r.type === 'folder').map((r) => r.id);
      if (folderIds.length > 0) {
        const { rows: fs } = await sql<RowOf['folder']>`
          select * from folders where id = any(${folderIds}::uuid[])`.execute(trx);
        // what each folder holds directly: active subfolders and active items (one query)
        const itemPart = (kind: ItemKind) => sql`
          select t.folder_id as id, 0 as folders, 1 as items from ${sql.table(TABLE[kind])} t
           where t.space_id = ${id} and t.home = 'resources'
             and t.folder_id = any(${folderIds}::uuid[]) and ${activeInList(kind)}`;
        const { rows: cs } = await sql<{ id: string; folders: number; items: number }>`
          ${liveFoldersCte(id)}
          select x.id, sum(x.folders)::int as folders, sum(x.items)::int as items from (
            select t.parent_id as id, 1 as folders, 0 as items from folders t
             where t.space_id = ${id} and t.parent_id = any(${folderIds}::uuid[])
               and ${activeInList('folder')}
            union all ${itemPart('document')}
          ) x group by x.id`.execute(trx);
        const countOf = new Map(cs.map((c) => [c.id, c]));
        for (const f of fs) {
          const c = countOf.get(f.id);
          loaded.set(f.id, {
            ...toFolder(f),
            entry: 'folder',
            folderCount: c?.folders ?? 0,
            itemCount: c?.items ?? 0,
          });
        }
      }
      const links = await inboxLinksOf(
        trx,
        id,
        page.filter((r) => r.type !== 'folder' && r.type !== 'link').map((r) => r.id),
      );
      return { rows, loaded, links };
    });
    return ResourcesPage.parse(
      toPage(
        result.rows,
        q.limit,
        (r) => {
          if (r.type === 'link') {
            return {
              entry: 'link',
              linkId: r.id,
              position: r.position,
              item: result.loaded.get(r.item_id!)!,
            };
          }
          const v = result.loaded.get(r.id)!;
          return r.type === 'folder'
            ? v
            : { ...v, entry: 'item', links: result.links.get(r.id) ?? [] };
        },
        (r) => [r.position, r.id],
      ),
    );
  });

  // The whole active folder tree of a space, flat (move dialog, breadcrumbs); not paginated: a
  // client needs all of it to draw a tree. Ordered by parent (root first), then position, id.
  app.get('/api/spaces/:id/folders', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const { rows } = await sql<RowOf['folder']>`
        ${liveFoldersCte(id)}
        select t.* from folders t
         where t.space_id = ${id} and ${activeInList('folder')}
         order by t.parent_id nulls first, t.position, t.id`.execute(trx);
      return rows;
    });
    return FoldersResponse.parse({
      folders: rows.map((f) => ({
        id: f.id,
        parentId: f.parent_id,
        title: f.title,
        position: f.position,
      })),
    });
  });

  // Projects (PA-17): the Active group by `sort`/`order` (default manual = position); completed by
  // completed_at desc, id. Areas (PA-18) likewise. `include=openTasks`: card data (content/para-lists.ts).
  app.get('/api/spaces/:id/projects', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(ProjectsQuery, request.query);
    return ProjectsPage.parse(await tx(me.id, (trx) => listProjects(trx, id, q, now())));
  });

  app.get('/api/spaces/:id/areas', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(AreasQuery, request.query);
    return AreasPage.parse(await tx(me.id, (trx) => listAreas(trx, id, q, now())));
  });
}

/**
 * The query of `inboxLinksOf`: `item_id = any(…)` (a plain column, leakproof, so
 * `item_links_item_idx` is usable under RLS).
 */
export function inboxLinksQuery(spaceId: string, itemIds: string[]) {
  return sql<{ item_id: string } & TaskListLink>`
    with owners (id, title, kind) as (
      select t.id, t.title, 'project' from projects t
       where t.space_id = ${spaceId} and ${activeInList('project')}
      union all
      select t.id, t.title, 'area' from areas t
       where t.space_id = ${spaceId} and ${activeInList('area')})
    select l.item_id, o.id, o.title, o.kind
      from item_links l join owners o on o.id = coalesce(l.project_id, l.area_id)
     where l.item_id = any(${itemIds}::uuid[])
     order by l.item_id, l.position collate "C", o.id`;
}

/**
 * The direct links of Inbox items to active projects and areas (the row chips), one query per page:
 * like the Tasks view's `links` (link position, then owner id).
 */
async function inboxLinksOf(
  trx: Transaction<DB>,
  spaceId: string,
  itemIds: string[],
): Promise<Map<string, TaskListLink[]>> {
  const out = new Map<string, TaskListLink[]>();
  if (itemIds.length === 0) return out;
  const { rows } = await inboxLinksQuery(spaceId, itemIds).execute(trx);
  for (const r of rows) {
    const list = out.get(r.item_id) ?? [];
    list.push({ id: r.id, title: r.title, kind: r.kind });
    out.set(r.item_id, list);
  }
  return out;
}
