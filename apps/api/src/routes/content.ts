import type { DB } from '@organizer/db';
import {
  Area,
  AreaRevision,
  AreasPage,
  CalendarEvent,
  CreateAreaBody,
  CreateDocumentBody,
  CreateEventBody,
  CreateTaskBody,
  DocumentMeta,
  DocumentRevision,
  DocumentsPage,
  DocumentsQuery,
  EntityParams,
  EventRevision,
  EventsPage,
  EventsQuery,
  ListQuery,
  RestoreRevisionBody,
  RevisionParams,
  RevisionsPage,
  SpaceParams,
  Task,
  TaskRevision,
  TasksPage,
  TasksQuery,
  TrashPage,
  UpdateAreaBody,
  UpdateDocumentBody,
  UpdateEventBody,
  UpdateTaskBody,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { decodeCursor, toPage } from '../content/cursor.js';
import { getRevision, listRevisions, restoreVersion, toSummary } from '../content/history.js';
import { isValidPosition } from '../content/position.js';
import {
  appendPosition,
  getLive,
  jsonb,
  liveAreasCte,
  parse,
  patchRow,
  requireAreaIn,
  requireLiveSpace,
  restoreRow,
  trashRow,
  type Kind,
  type RowOf,
} from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidPosition, invalidRequest } from '../errors.js';
import { currentUser } from './me.js';

const iso = (v: Date | string) => new Date(v).toISOString();
const isoOrNull = (v: Date | string | null) => (v === null ? null : iso(v));

/** Fields every content object has (E5). */
function base(row: RowOf[Kind]) {
  return {
    id: row.id,
    spaceId: row.space_id,
    version: row.version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
  };
}

export const toArea = (r: RowOf['area']): Area =>
  Area.parse({ ...base(r), parentId: r.parent_id, title: r.title, position: r.position });

export const toDocument = (r: RowOf['document']): DocumentMeta =>
  DocumentMeta.parse({ ...base(r), areaId: r.area_id, title: r.title, position: r.position });

export const toTask = (r: RowOf['task']): Task =>
  Task.parse({
    ...base(r),
    areaId: r.area_id,
    title: r.title,
    description: r.description,
    status: r.status,
    done: r.status === 'done',
    completedAt: isoOrNull(r.completed_at),
    dueAt: isoOrNull(r.due_at),
    priority: r.priority,
    position: r.position,
  });

export const toEvent = (r: RowOf['event']): CalendarEvent =>
  CalendarEvent.parse({
    ...base(r),
    areaId: r.area_id,
    title: r.title,
    description: r.description,
    startsAt: iso(r.start_at),
    endsAt: iso(r.end_at),
    allDay: r.all_day,
    location: r.location,
    timezone: r.timezone,
    position: r.position,
  });

/** API field of a PATCH body → the columns it writes (for the conflict check). */
export const FIELD_COLUMNS = {
  area: { title: ['title'], parentId: ['parent_id'], position: ['position'] },
  document: { title: ['title'], areaId: ['area_id'], position: ['position'] },
  task: {
    title: ['title'],
    description: ['description'],
    status: ['status', 'completed_at'],
    dueAt: ['due_at'],
    priority: ['priority'],
    areaId: ['area_id'],
    position: ['position'],
  },
  event: {
    title: ['title'],
    description: ['description'],
    startsAt: ['start_at'],
    endsAt: ['end_at'],
    allDay: ['all_day'],
    location: ['location'],
    timezone: ['timezone'],
    areaId: ['area_id'],
    position: ['position'],
  },
} as const satisfies Record<Kind, Record<string, readonly string[]>>;

/** 400 invalid_position unless `position` is absent or a valid fractional-index key. */
export function checkPosition(position: string | undefined): void {
  if (position !== undefined && !isValidPosition(position)) throw invalidPosition();
}

// Cursor shapes: the sort key of the last item on the page.
const PosCursor = z.tuple([z.string(), z.uuid()]);
const AreaCursor = z.tuple([z.uuid(), z.string(), z.uuid()]);
const TimeCursor = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);
const VersionCursor = z.tuple([z.number().int().min(1).max(2147483647)]);

const cond = (enabled: boolean, fragment: () => RawBuilder<unknown>) =>
  enabled ? sql`and ${fragment()}` : sql``;

/** New position: the client's (validated), or after the last sibling under `parentId`. */
async function positionFor(
  trx: Transaction<DB>,
  kind: Kind,
  parentId: string,
  position: string | undefined,
): Promise<string> {
  return position ?? appendPosition(trx, kind, parentId);
}

/**
 * Areas, documents, tasks and events (metadata). Visibility and write permission come from RLS;
 * trash, conflict and position rules are described in CLAUDE.md (Auth) and content/store.ts.
 */
export function registerContentRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  // Common item routes for all four kinds: GET by id, DELETE (to the trash), restore.
  // History (H1–H3): list and read revisions (any member), restore one (editor, owner).
  const routes = [
    ['area', 'areas', toArea, AreaRevision],
    ['document', 'documents', toDocument, DocumentRevision],
    ['task', 'tasks', toTask, TaskRevision],
    ['event', 'events', toEvent, EventRevision],
  ] as const;
  for (const [kind, path, toApi, Detail] of routes) {
    const map = toApi as (row: RowOf[Kind]) => unknown;
    app.get(`/api/${path}/:id`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      return map(await tx(me.id, (trx) => getLive(trx, kind, id)));
    });
    app.delete(`/api/${path}/:id`, async (request, reply) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      await tx(me.id, (trx) => trashRow(trx, kind, id));
      return reply.code(204).send();
    });
    app.post(`/api/${path}/:id/restore`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      return map(await tx(me.id, (trx) => restoreRow(trx, kind, id)));
    });
    app.get(`/api/${path}/:id/revisions`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const q = parse(ListQuery, request.query);
      const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, VersionCursor);
      const rows = await tx(me.id, async (trx) => {
        await getLive(trx, kind, id);
        return listRevisions(trx, kind, id, after?.[0], q.limit + 1);
      });
      return RevisionsPage.parse(
        toPage(
          rows,
          q.limit,
          (r) => toSummary(kind, r),
          (r) => [r.version],
        ),
      );
    });
    app.get(`/api/${path}/:id/revisions/:version`, async (request) => {
      const me = currentUser(request);
      const { id, version } = parse(RevisionParams, request.params);
      const rev = await tx(me.id, async (trx) => {
        await getLive(trx, kind, id);
        return getRevision(trx, kind, id, version);
      });
      // The snapshot has the table's columns (timestamps as JSON strings): the object's mapper
      // gives it the object's API shape, without content, ydoc, plain_text or search.
      return Detail.parse({
        ...toSummary(kind, rev),
        snapshot: map(rev.snapshot as unknown as RowOf[Kind]),
      });
    });
    // Restore a version as a new version. For documents this restores METADATA ONLY (title, area,
    // position): the text is restored through the co-editing server (`apps/collab`, stateless
    // `{type:"restore", version}`, ADR-018), never here.
    app.post(`/api/${path}/:id/revisions/:version/restore`, async (request) => {
      const me = currentUser(request);
      const { id, version } = parse(RevisionParams, request.params);
      const { baseVersion } = parse(RestoreRevisionBody, request.body);
      return map(
        await tx(me.id, (trx) => restoreVersion(trx, kind, id, version, baseVersion, map)),
      );
    });
  }

  // ------------------------------------------------------------ areas

  app.get('/api/spaces/:id/areas', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(ListQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, AreaCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const { rows } = await sql<RowOf['area']>`
        ${liveAreasCte(id)}
        select t.* from areas t join live_areas l on l.id = t.id
         where t.space_id = ${id} and t.parent_id is not null
           ${cond(after !== undefined, () => sql`(t.parent_id, t.position, t.id) > (${after![0]}::uuid, ${after![1]}::text collate "C", ${after![2]}::uuid)`)}
         order by t.parent_id, t.position, t.id
         limit ${q.limit + 1}`.execute(trx);
      return rows;
    });
    return AreasPage.parse(toPage(rows, q.limit, toArea, (r) => [r.parent_id, r.position, r.id]));
  });

  app.post('/api/areas', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateAreaBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, body.spaceId);
      const parentId = body.parentId ?? body.spaceId;
      await requireAreaIn(trx, body.spaceId, parentId);
      const position = await positionFor(trx, 'area', parentId, body.position);
      return trx
        .insertInto('areas')
        .values({ space_id: body.spaceId, parent_id: parentId, title: body.title, position })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    return reply.code(201).send(toArea(row));
  });

  app.patch('/api/areas/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateAreaBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'area', id, body, FIELD_COLUMNS.area, toArea, async (cur) => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        if (body.parentId !== undefined && body.parentId !== cur.parent_id) {
          await requireAreaIn(trx, cur.space_id, body.parentId);
          set.parent_id = body.parentId;
          set.position = await positionFor(trx, 'area', body.parentId, body.position);
        }
        if (body.position !== undefined) set.position = body.position;
        return set;
      }),
    );
    return toArea(row);
  });

  // ------------------------------------------------------------ documents

  app.get('/api/spaces/:id/documents', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(DocumentsQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, PosCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const { rows } = await sql<RowOf['document']>`
        ${liveAreasCte(id)}
        select t.* from documents t join live_areas l on l.id = t.area_id
         where t.space_id = ${id} and t.deleted_at is null
           ${cond(q.areaId !== undefined, () => sql`t.area_id = ${q.areaId}`)}
           ${cond(after !== undefined, () => sql`(t.position, t.id) > (${after![0]}::text collate "C", ${after![1]}::uuid)`)}
         order by t.position, t.id
         limit ${q.limit + 1}`.execute(trx);
      return rows;
    });
    return DocumentsPage.parse(toPage(rows, q.limit, toDocument, (r) => [r.position, r.id]));
  });

  app.post('/api/documents', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateDocumentBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, body.spaceId);
      const areaId = body.areaId ?? body.spaceId;
      await requireAreaIn(trx, body.spaceId, areaId);
      const position = await positionFor(trx, 'document', areaId, body.position);
      return trx
        .insertInto('documents')
        .values({ space_id: body.spaceId, area_id: areaId, title: body.title, position })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    return reply.code(201).send(toDocument(row));
  });

  app.patch('/api/documents/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateDocumentBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'document', id, body, FIELD_COLUMNS.document, toDocument, async (cur) => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        await moveArea(trx, 'document', cur, body.areaId, body.position, set);
        return set;
      }),
    );
    return toDocument(row);
  });

  // ------------------------------------------------------------ tasks

  app.get('/api/spaces/:id/tasks', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(TasksQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, PosCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const { rows } = await sql<RowOf['task']>`
        ${liveAreasCte(id)}
        select t.* from tasks t join live_areas l on l.id = t.area_id
         where t.space_id = ${id} and t.deleted_at is null
           ${cond(q.areaId !== undefined, () => sql`t.area_id = ${q.areaId}`)}
           ${cond(q.done === 'true', () => sql`t.status = 'done'`)}
           ${cond(q.done === 'false', () => sql`t.status <> 'done'`)}
           ${cond(q.dueBefore !== undefined, () => sql`t.due_at < ${q.dueBefore}::timestamptz`)}
           ${cond(q.dueAfter !== undefined, () => sql`t.due_at >= ${q.dueAfter}::timestamptz`)}
           ${cond(after !== undefined, () => sql`(t.position, t.id) > (${after![0]}::text collate "C", ${after![1]}::uuid)`)}
         order by t.position, t.id
         limit ${q.limit + 1}`.execute(trx);
      return rows;
    });
    return TasksPage.parse(toPage(rows, q.limit, toTask, (r) => [r.position, r.id]));
  });

  app.post('/api/tasks', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateTaskBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, body.spaceId);
      const areaId = body.areaId ?? body.spaceId;
      await requireAreaIn(trx, body.spaceId, areaId);
      const position = await positionFor(trx, 'task', areaId, body.position);
      const status = body.status ?? 'todo';
      return trx
        .insertInto('tasks')
        .values({
          space_id: body.spaceId,
          area_id: areaId,
          title: body.title,
          description: jsonb(body.description ?? []),
          status,
          completed_at: status === 'done' ? sql<Date>`now()` : null,
          due_at: body.dueAt ?? null,
          priority: body.priority ?? 0,
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    return reply.code(201).send(toTask(row));
  });

  app.patch('/api/tasks/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateTaskBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'task', id, body, FIELD_COLUMNS.task, toTask, async (cur) => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        if (body.description !== undefined) set.description = jsonb(body.description);
        if (body.status !== undefined && body.status !== cur.status) {
          set.status = body.status;
          set.completed_at = body.status === 'done' ? sql`now()` : null;
        }
        if (body.dueAt !== undefined) set.due_at = body.dueAt;
        if (body.priority !== undefined) set.priority = body.priority;
        await moveArea(trx, 'task', cur, body.areaId, body.position, set);
        return set;
      }),
    );
    return toTask(row);
  });

  // ------------------------------------------------------------ events

  app.get('/api/spaces/:id/events', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(EventsQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, TimeCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      // Overlapping [from, to): starts before `to` and ends after `from` (a zero-length event
      // at `from` counts).
      const { rows } = await sql<RowOf['event'] & { _start: string }>`
        ${liveAreasCte(id)}
        select t.*, to_json(t.start_at) #>> '{}' as "_start" from events t
          join live_areas l on l.id = t.area_id
         where t.space_id = ${id} and t.deleted_at is null
           and t.start_at < ${q.to}::timestamptz
           and (t.end_at > ${q.from}::timestamptz or t.start_at >= ${q.from}::timestamptz)
           ${cond(after !== undefined, () => sql`(t.start_at, t.id) > (${after![0]}::timestamptz, ${after![1]}::uuid)`)}
         order by t.start_at, t.id
         limit ${q.limit + 1}`.execute(trx);
      return rows;
    });
    return EventsPage.parse(toPage(rows, q.limit, toEvent, (r) => [r._start, r.id]));
  });

  app.post('/api/events', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateEventBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, body.spaceId);
      const areaId = body.areaId ?? body.spaceId;
      await requireAreaIn(trx, body.spaceId, areaId);
      const position = await positionFor(trx, 'event', areaId, body.position);
      return trx
        .insertInto('events')
        .values({
          space_id: body.spaceId,
          area_id: areaId,
          title: body.title,
          description: jsonb(body.description ?? []),
          start_at: body.startsAt,
          end_at: body.endsAt,
          all_day: body.allDay ?? false,
          location: body.location ?? null,
          timezone: body.timezone ?? 'UTC',
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
    });
    return reply.code(201).send(toEvent(row));
  });

  app.patch('/api/events/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateEventBody, request.body);
    checkPosition(body.position);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'event', id, body, FIELD_COLUMNS.event, toEvent, async (cur) => {
        const start = body.startsAt ?? cur.start_at;
        const end = body.endsAt ?? cur.end_at;
        if (new Date(end).getTime() < new Date(start).getTime()) throw invalidRequest();
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        if (body.description !== undefined) set.description = jsonb(body.description);
        if (body.startsAt !== undefined) set.start_at = body.startsAt;
        if (body.endsAt !== undefined) set.end_at = body.endsAt;
        if (body.allDay !== undefined) set.all_day = body.allDay;
        if (body.location !== undefined) set.location = body.location;
        if (body.timezone !== undefined) set.timezone = body.timezone;
        await moveArea(trx, 'event', cur, body.areaId, body.position, set);
        return set;
      }),
    );
    return toEvent(row);
  });

  // ------------------------------------------------------------ trash

  app.get('/api/spaces/:id/trash', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(ListQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, TimeCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      // list_trash raises 42501 (403) for a viewer.
      const { rows } = await sql<{
        entity_type: Kind;
        id: string;
        title: string;
        deleted_at: Date;
        deleted_by: string | null;
        _deleted: string;
      }>`
        select x.*, to_json(x.deleted_at) #>> '{}' as "_deleted" from list_trash(${id}) x
         ${after === undefined ? sql`` : sql`where (x.deleted_at, x.id) < (${after[0]}::timestamptz, ${after[1]}::uuid)`}
         order by x.deleted_at desc, x.id desc
         limit ${q.limit + 1}`.execute(trx);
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
        }),
        (r) => [r._deleted, r.id],
      ),
    );
  });
}

/**
 * PATCH `areaId` / `position` of a document, task or event: a new area must be a live area of
 * the same space; moving without a position appends after the last item of the new area.
 */
async function moveArea(
  trx: Transaction<DB>,
  kind: Exclude<Kind, 'area'>,
  cur: { space_id: string; area_id: string },
  areaId: string | undefined,
  position: string | undefined,
  set: Record<string, unknown>,
): Promise<void> {
  if (areaId !== undefined && areaId !== cur.area_id) {
    await requireAreaIn(trx, cur.space_id, areaId);
    set.area_id = areaId;
    set.position = await positionFor(trx, kind, areaId, position);
  } else if (position !== undefined) {
    set.position = position;
  }
}
