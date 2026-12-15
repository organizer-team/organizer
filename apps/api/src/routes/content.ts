import type { DB } from '@organizer/db';
import {
  AreaRevision,
  CalendarEvent,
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
  OccurrenceDeleteQuery,
  OccurrenceParams,
  OccurrencePatchBody,
  OccurrenceResult,
  FolderRevision,
  HistoryPage,
  ListQuery,
  MoveItemBody,
  ProjectRevision,
  RestoredArea,
  RestoredDocument,
  RestoredEvent,
  RestoredFolder,
  RestoredProject,
  RestoredTask,
  RestoreBody,
  RestoreRevisionBody,
  RevisionParams,
  RevisionsPage,
  SpaceParams,
  Task,
  TaskRevision,
  TasksListQuery,
  TasksListResponse,
  UpdateDocumentBody,
  UpdateEventBody,
  UpdateTaskBody,
  type LinkTarget,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { decodeCursor, toPage } from '../content/cursor.js';
import { addLink } from '../content/links.js';
import {
  getRevision,
  historyKey,
  listHistory,
  listRevisions,
  restoreVersion,
  toHistoryEntry,
  toSummary,
} from '../content/history.js';
import { derivedColumns, localOf, seriesOf, writeDerivedOf } from '../content/events.js';
import {
  cancelOccurrence,
  changedKeys,
  exceptionConflicts,
  exceptionsOf,
  patchOccurrence,
  seriesExceptions,
} from '../content/occurrences.js';
import { isValidPosition } from '../content/position.js';
import { checkRoutineDate, ruleSetup, STATUS_COLUMNS, todayOf } from '../content/routines.js';
import { listTasks } from '../content/tasks-list.js';
import { toArea, toFolder, toProject } from '../content/para-map.js';
import {
  activeInList,
  appendPosition,
  getLive,
  liveFoldersCte,
  lockLive,
  parse,
  patchRow,
  requireLiveSpace,
  requireTargetFolder,
  restoreRow,
  TABLE,
  trashRow,
  type Home,
  type ItemKind,
  type Kind,
  type RowOf,
} from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import {
  editConflict,
  forbidden,
  invalidPosition,
  invalidRequest,
  notImplemented,
} from '../errors.js';
import { currentUser } from './me.js';

const iso = (v: Date | string) => new Date(v).toISOString();
const isoOrNull = (v: Date | string | null) => (v === null ? null : iso(v));

/** Fields every content object has (E5). */
function base(row: RowOf[ItemKind]) {
  return {
    id: row.id,
    spaceId: row.space_id,
    version: row.version,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    // a revision snapshot written before archive existed has no archived_* keys
    archivedAt: isoOrNull(row.archived_at ?? null),
    archivedBy: row.archived_by ?? null,
  };
}

/** The home of an item (ADR-019): Inbox, or Resources with its folder (null = the root). */
function homeOf(row: RowOf[ItemKind]) {
  return { home: row.home, folderId: row.folder_id };
}

export const toDocument = (r: RowOf['document']): DocumentMeta =>
  DocumentMeta.parse({ ...base(r), ...homeOf(r), title: r.title, position: r.position });

export const toTask = (r: RowOf['task']): Task =>
  Task.parse({
    ...base(r),
    ...homeOf(r),
    title: r.title,
    description: r.description,
    status: r.status,
    done: r.status === 'done',
    completedAt: isoOrNull(r.completed_at),
    // a `date`: pg returns it as `YYYY-MM-DD` (createDb), as does a revision snapshot
    dueDate: r.due_date,
    assigneeId: r.assignee_id,
    priority: r.priority,
    position: r.position,
    repeatRule: r.repeat_rule,
    repeatStart: r.repeat_start,
    repeatMode: r.repeat_mode,
    repeatCount: r.repeat_count,
  });

/**
 * An event (para-model f.2): the stored local fields (`start_local` / `end_local` as
 * `YYYY-MM-DDTHH:mm`, the dates as `YYYY-MM-DD`) and the derived instants (read only). Also maps a
 * revision snapshot (timestamps as JSON strings).
 */
export const toEvent = (r: RowOf['event']): CalendarEvent =>
  CalendarEvent.parse({
    ...base(r),
    ...homeOf(r),
    title: r.title,
    description: r.description,
    allDay: r.all_day,
    startLocal: localOf(r.start_local),
    endLocal: localOf(r.end_local),
    startDate: r.start_date ?? null,
    endDate: r.end_date ?? null,
    timezone: r.timezone,
    rrule: r.rrule ?? null,
    exceptions: r.exceptions ?? {},
    startsAt: iso(r.start_at),
    endsAt: iso(r.end_at),
    recurrenceEndsAt: isoOrNull(r.recurrence_end_at ?? null),
    location: r.location,
    position: r.position,
  });

/** API field of a PATCH body → the columns it writes (for the conflict check). */
export const FIELD_COLUMNS = {
  document: { title: ['title'] },
  task: {
    title: ['title'],
    description: ['description'],
    // a routine's completion changes repeat_count (and due_date): a PATCH of status then conflicts (e.5)
    status: STATUS_COLUMNS,
    dueDate: ['due_date'],
    assigneeId: ['assignee_id'],
    priority: ['priority'],
    repeatRule: ['repeat_rule'],
    repeatStart: ['repeat_start'],
    repeatMode: ['repeat_mode'],
    // the client's date, not a field
    today: [],
  },
  // the derived start_at, end_at, recurrence_end_at never appear in changed_fields
  event: {
    title: ['title'],
    description: ['description'],
    allDay: ['all_day'],
    startLocal: ['start_local'],
    endLocal: ['end_local'],
    startDate: ['start_date'],
    endDate: ['end_date'],
    timezone: ['timezone'],
    rrule: ['rrule'],
    location: ['location'],
  },
} as const satisfies Record<ItemKind, Record<string, readonly string[]>>;

/**
 * The rule columns a task PATCH writes (TK-09, para-model e.1): `repeatRule: null` stops repeating (due
 * date and start kept). A rule newly set or changed goes through `ruleSetup`: `repeatStart` from the body,
 * else the due date (given or stored; with none, the rule's first date from `today`, which also becomes
 * the due date). A new `repeatStart` alone under the current rule is checked the same way. With a rule,
 * `repeatStart: null` is 400, and a new `dueDate` must lie in the routine window (`checkRoutineDate`).
 * `repeatStart` without any rule is stored as given.
 */
function routinePatch(cur: RowOf['task'], body: UpdateTaskBody): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  const today = todayOf(body);
  const rule = body.repeatRule !== undefined ? body.repeatRule : cur.repeat_rule;
  const ruleSet = body.repeatRule != null && body.repeatRule !== cur.repeat_rule;
  if (rule === null) {
    if (body.repeatRule === null) set.repeat_rule = null;
    if (body.repeatStart !== undefined) set.repeat_start = body.repeatStart;
    return set;
  }
  if (body.repeatStart === null) throw invalidRequest();
  const due = body.dueDate !== undefined ? body.dueDate : cur.due_date;
  if (!ruleSet && body.repeatStart === undefined) {
    if (body.dueDate !== undefined) checkRoutineDate(body.dueDate, today);
    return set;
  }
  const r = ruleSetup({ rule, start: body.repeatStart ?? null, due, ruleSet, today });
  if (ruleSet) set.repeat_rule = rule;
  set.repeat_start = r.start;
  if (r.due !== due) set.due_date = r.due;
  return set;
}

/**
 * Fields a task PATCH rewrites without naming them (for the conflict check): a newly set or changed
 * rule without `repeatStart` rewrites the start (`ruleSetup`), and without a due date (none stored, none
 * given) it also writes the first due date; a concurrent edit of those since `baseVersion` conflicts
 * instead of being lost.
 */
function routineImplied(cur: RowOf['task'], body: UpdateTaskBody): string[] {
  const ruleSet = body.repeatRule != null && body.repeatRule !== cur.repeat_rule;
  if (!ruleSet) return [];
  const out: string[] = [];
  if (body.repeatStart === undefined) out.push('repeatStart');
  if (cur.due_date === null && body.dueDate === undefined) out.push('dueDate');
  return out;
}

/** The time fields of an event PATCH that change the derived instants. */
const EVENT_TIME_FIELDS = [
  'allDay',
  'startLocal',
  'endLocal',
  'startDate',
  'endDate',
  'timezone',
  'rrule',
] as const;

/**
 * The columns an event PATCH writes for its time fields (para-model f.2), from the merged event: the
 * fields must fit its kind (`startLocal` / `endLocal` on a timed event, `startDate` / `endDate` on an
 * all-day one, else 400); switching `allDay` needs both fields of the new kind and clears the other
 * pair. A new `timezone` keeps the wall clock and moves the instants (EV-04 c3). The derived instants
 * are recomputed; an invalid result (end before start, the rule's UNTIL form, UNTIL before the start,
 * a rule without dates) is 400. The whole series is edited ("only this event": the occurrence routes;
 * exceptions are stripped and pruned by `seriesExceptions`).
 */
function eventTimePatch(cur: RowOf['event'], body: UpdateEventBody): Record<string, unknown> {
  if (!EVENT_TIME_FIELDS.some((f) => body[f] !== undefined)) return {};
  const allDay = body.allDay ?? cur.all_day;
  const switching = allDay !== cur.all_day;
  const set: Record<string, unknown> = {};
  if (allDay) {
    if (body.startLocal !== undefined || body.endLocal !== undefined) throw invalidRequest();
    if (switching && (body.startDate === undefined || body.endDate === undefined)) {
      throw invalidRequest();
    }
  } else {
    if (body.startDate !== undefined || body.endDate !== undefined) throw invalidRequest();
    if (switching && (body.startLocal === undefined || body.endLocal === undefined)) {
      throw invalidRequest();
    }
  }
  const series = {
    allDay,
    startLocal: allDay ? null : (body.startLocal ?? localOf(cur.start_local)),
    endLocal: allDay ? null : (body.endLocal ?? localOf(cur.end_local)),
    startDate: allDay ? (body.startDate ?? cur.start_date) : null,
    endDate: allDay ? (body.endDate ?? cur.end_date) : null,
    timezone: body.timezone ?? cur.timezone,
    rrule: body.rrule !== undefined ? body.rrule : cur.rrule,
  };
  Object.assign(set, derivedColumns(series));
  if (switching) set.all_day = allDay;
  if (switching || body.startLocal !== undefined) set.start_local = series.startLocal;
  if (switching || body.endLocal !== undefined) set.end_local = series.endLocal;
  if (switching || body.startDate !== undefined) set.start_date = series.startDate;
  if (switching || body.endDate !== undefined) set.end_date = series.endDate;
  if (body.timezone !== undefined) set.timezone = body.timezone;
  if (body.rrule !== undefined) set.rrule = body.rrule;
  return set;
}

/**
 * Fields an event PATCH depends on without naming them (conflict check): switching `allDay` clears the
 * other pair of time fields; a rule with UNTIL is only valid for the current `allDay` (the UNTIL form),
 * so a concurrent `allDay` switch is a 409 conflict rather than a 400.
 */
function eventImplied(cur: RowOf['event'], body: UpdateEventBody): string[] {
  if (body.allDay === undefined) {
    return body.rrule != null && body.rrule.includes('UNTIL=') ? ['allDay'] : [];
  }
  if (body.allDay === cur.all_day) return [];
  return body.allDay ? ['startLocal', 'endLocal'] : ['startDate', 'endDate'];
}

/** 400 invalid_position unless `position` is absent or a valid fractional-index key. */
export function checkPosition(position: string | undefined): void {
  if (position !== undefined && !isValidPosition(position)) throw invalidPosition();
}

// Cursor shapes: the sort key of the last item on the page.
const PosCursor = z.tuple([z.string(), z.uuid()]);
const TimeCursor = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);
const VersionCursor = z.tuple([z.number().int().min(1).max(2147483647)]);
/** Container history: `created_at` (UTC, microseconds), 0 revision / 1 link entry, version or log id. */
const HistoryCursor = z.tuple([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  z.union([z.literal(0), z.literal(1)]),
  z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
]);

const cond = (enabled: boolean, fragment: () => RawBuilder<unknown>) =>
  enabled ? sql`and ${fragment()}` : sql``;

const INBOX: Home = { home: 'inbox', folderId: null };
const RESOURCES_ROOT: Home = { home: 'resources', folderId: null };

/**
 * The home a create or move body asks for (b.5, b.6): a folder (`folderId`), the Resources root
 * (`home: "resources"`), the Inbox (`home: "inbox"`), else `fallback` (create: the Inbox; move: the
 * current home). A `folderId` of null counts as absent.
 */
export function requestedHome(
  body: { home?: 'inbox' | 'resources'; folderId?: string | null },
  fallback: Home,
): Home {
  if (typeof body.folderId === 'string') return { home: 'resources', folderId: body.folderId };
  if (body.home === 'resources') return { home: 'resources', folderId: null };
  if (body.home === 'inbox') return INBOX;
  return fallback;
}

/**
 * Where a new item goes and its position (b.6), in the caller's transaction: the space must be live
 * (404); a folder must be visible (404), of the space (422 cross_space) and live (409 parent_trashed).
 * With a non-empty `linkTo` and no place: the Resources root (D25). Position: the client's (validated
 * before), or after the last sibling of that home.
 */
async function placeNew(
  trx: Transaction<DB>,
  kind: ItemKind,
  body: {
    spaceId: string;
    home?: 'inbox' | 'resources';
    folderId?: string | null;
    position?: string;
    linkTo?: readonly LinkTarget[];
  },
): Promise<Home & { position: string }> {
  await requireLiveSpace(trx, body.spaceId);
  const linked = (body.linkTo?.length ?? 0) > 0;
  const home = requestedHome(body, linked ? RESOURCES_ROOT : INBOX);
  if (home.folderId !== null) await requireTargetFolder(trx, body.spaceId, home.folderId);
  const position = body.position ?? (await appendPosition(trx, kind, body.spaceId, home));
  return { ...home, position };
}

/**
 * Links a new item to the projects and areas of `linkTo` (b.6), appended at their ends, in the create's
 * transaction: any invalid target (404, 422 cross_space, 409) fails the whole create.
 */
async function linkNew(
  trx: Transaction<DB>,
  kind: ItemKind,
  id: string,
  linkTo: readonly LinkTarget[] | undefined,
): Promise<void> {
  for (const target of linkTo ?? []) await addLink(trx, target, { type: kind, id });
}

/**
 * `POST /api/<item>/:id/move` (b.5): to the Inbox, the Resources root or a folder, or a new position in
 * the current home. No `baseVersion`: the last write wins. A new home without a position appends after
 * its last sibling; the same home without one keeps the position. The update writes a revision (the
 * entity triggers). 404 not visible, 403 viewer, 409 parent_trashed, 422 cross_space.
 */
export async function moveItem<K extends ItemKind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  body: MoveItemBody,
): Promise<RowOf[K]> {
  const row = await lockLive(trx, kind, id);
  const target = requestedHome(body, { home: row.home, folderId: row.folder_id });
  const same = target.home === row.home && target.folderId === row.folder_id;
  if (target.folderId !== null && target.folderId !== row.folder_id) {
    await requireTargetFolder(trx, row.space_id, target.folderId);
  }
  const position =
    body.position ?? (same ? row.position : await appendPosition(trx, kind, row.space_id, target));
  if (same && position === row.position) return row;
  const { rows } = await sql<RowOf[K]>`
    update ${sql.table(TABLE[kind])}
       set home = ${target.home}::item_home, folder_id = ${target.folderId}::uuid,
           position = ${position}
     where id = ${id} returning *`.execute(trx);
  if (!rows[0]) throw forbidden();
  return rows[0];
}

/**
 * Documents, tasks and events (metadata), and the common routes (get, delete, restore, history) of
 * every content kind; projects, areas, folders and the Inbox and Resources lists are in `para.ts`.
 * Visibility and write permission come from RLS;
 * trash, conflict and position rules are described in CLAUDE.md (Auth) and content/store.ts.
 */
export function registerContentRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  // Common routes for every content kind: GET by id, DELETE (to the trash), restore.
  // History (H1–H3): list and read revisions (any member), restore one (editor, owner).
  const routes = [
    ['project', 'projects', toProject, ProjectRevision, RestoredProject],
    ['area', 'areas', toArea, AreaRevision, RestoredArea],
    ['folder', 'folders', toFolder, FolderRevision, RestoredFolder],
    ['document', 'documents', toDocument, DocumentRevision, RestoredDocument],
    ['task', 'tasks', toTask, TaskRevision, RestoredTask],
    ['event', 'events', toEvent, EventRevision, RestoredEvent],
  ] as const;
  for (const [kind, path, toApi, Detail, Restored] of routes) {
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
    // Out of the trash; items accept `{ toInbox: true }` (into the Inbox instead of their folder, d.2).
    app.post(`/api/${path}/:id/restore`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const body = parse(RestoreBody, request.body ?? {});
      return map(await tx(me.id, (trx) => restoreRow(trx, kind, id, body.toInbox === true)));
    });
    app.get(`/api/${path}/:id/revisions`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const q = parse(ListQuery, request.query);
      if (kind === 'project' || kind === 'area' || kind === 'folder') {
        // Containers: revisions merged with link changes (para-model g).
        const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, HistoryCursor);
        const rows = await tx(me.id, async (trx) => {
          await getLive(trx, kind, id);
          return listHistory(trx, kind, id, after, q.limit + 1);
        });
        return HistoryPage.parse(toPage(rows, q.limit, (r) => toHistoryEntry(kind, r), historyKey));
      }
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
    // Restore a version as a new version. For documents this restores METADATA ONLY (title, home,
    // folder, position): the text is restored through the co-editing server (`apps/collab`, stateless
    // `{type:"restore", version}`, ADR-018), never here. An item whose snapshot folder was deleted
    // forever lands in the Inbox (`movedToInbox: true`), a folder whose parent was deleted forever
    // at the Resources root (`movedToRoot: true`); absent otherwise.
    app.post(`/api/${path}/:id/revisions/:version/restore`, async (request) => {
      const me = currentUser(request);
      const { id, version } = parse(RevisionParams, request.params);
      const { baseVersion } = parse(RestoreRevisionBody, request.body);
      // events: the derived instants of the snapshot are written just before restore_revision (no
      // version of their own), so the restored version's revision snapshot has them (para-model g)
      const { row, movedToInbox, movedToRoot } = await tx(me.id, (trx) =>
        restoreVersion(
          trx,
          kind,
          id,
          version,
          baseVersion,
          map,
          kind === 'event' ? (rev) => writeDerivedOf(trx, id, rev.snapshot) : undefined,
        ),
      );
      return Restored.parse({
        ...(map(row) as object),
        ...(movedToInbox ? { movedToInbox: true } : {}),
        ...(movedToRoot ? { movedToRoot: true } : {}),
      });
    });
  }

  // Moves between homes and reorder (b.5) for the item kinds.
  const itemRoutes = [
    ['document', 'documents', toDocument],
    ['task', 'tasks', toTask],
    ['event', 'events', toEvent],
  ] as const;
  for (const [kind, path, toApi] of itemRoutes) {
    const map = toApi as (row: RowOf[ItemKind]) => unknown;
    app.post(`/api/${path}/:id/move`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const body = parse(MoveItemBody, request.body);
      checkPosition(body.position);
      return map(await tx(me.id, (trx) => moveItem(trx, kind, id, body)));
    });
  }

  // ------------------------------------------------------------ documents

  app.get('/api/spaces/:id/documents', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(DocumentsQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, PosCursor);
    const rows = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, id);
      const { rows } = await sql<RowOf['document']>`
        ${liveFoldersCte(id)}
        select t.* from documents t
         where t.space_id = ${id} and ${activeInList('document')}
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
      const place = await placeNew(trx, 'document', body);
      const row = await trx
        .insertInto('documents')
        .values({
          space_id: body.spaceId,
          home: place.home,
          folder_id: place.folderId,
          title: body.title,
          position: place.position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await linkNew(trx, 'document', row.id, body.linkTo);
      return row;
    });
    return reply.code(201).send(toDocument(row));
  });

  app.patch('/api/documents/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateDocumentBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'document', id, body, FIELD_COLUMNS.document, toDocument, async () => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        return set;
      }),
    );
    return toDocument(row);
  });

  // ------------------------------------------------------------ tasks

  // The space-wide Tasks view (para-model i.5, TK-07): filters, sorts, keyset paging.
  app.get('/api/spaces/:id/tasks', async (request) => {
    const me = currentUser(request);
    const { id } = parse(SpaceParams, request.params);
    const q = parse(TasksListQuery, request.query);
    return TasksListResponse.parse(await tx(me.id, (trx) => listTasks(trx, id, me.id, q)));
  });

  app.post('/api/tasks', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateTaskBody, request.body);
    checkPosition(body.position);
    // routine (TK-09 c3): with a rule and no due date, the first date of the rule from `today`
    const today = todayOf(body);
    if (body.repeatRule != null && body.repeatStart === null) throw invalidRequest();
    const rule =
      body.repeatRule == null
        ? { start: body.repeatStart ?? null, due: body.dueDate ?? null }
        : ruleSetup({
            rule: body.repeatRule,
            start: body.repeatStart ?? null,
            due: body.dueDate ?? null,
            ruleSet: true,
            today,
          });
    const row = await tx(me.id, async (trx) => {
      const { position, ...home } = await placeNew(trx, 'task', body);
      const status = body.status ?? 'todo';
      const row = await trx
        .insertInto('tasks')
        .values({
          space_id: body.spaceId,
          home: home.home,
          folder_id: home.folderId,
          title: body.title,
          description: body.description ?? '',
          status,
          completed_at: status === 'done' ? sql<Date>`now()` : null,
          due_date: rule.due,
          assignee_id: body.assigneeId ?? null,
          priority: body.priority ?? 0,
          position,
          repeat_rule: body.repeatRule ?? null,
          repeat_start: rule.start,
          repeat_mode: body.repeatMode ?? 'by_schedule',
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await linkNew(trx, 'task', row.id, body.linkTo);
      return row;
    });
    return reply.code(201).send(toTask(row));
  });

  app.patch('/api/tasks/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateTaskBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(
        trx,
        'task',
        id,
        body,
        FIELD_COLUMNS.task,
        toTask,
        async (cur) => {
          const set: Record<string, unknown> = {};
          if (body.title !== undefined) set.title = body.title;
          if (body.description !== undefined) set.description = body.description;
          if (body.status !== undefined && body.status !== cur.status) {
            set.status = body.status;
            set.completed_at = body.status === 'done' ? sql`now()` : null;
          }
          if (body.dueDate !== undefined) set.due_date = body.dueDate;
          if (body.assigneeId !== undefined) set.assignee_id = body.assigneeId;
          if (body.priority !== undefined) set.priority = body.priority;
          if (body.repeatMode !== undefined) set.repeat_mode = body.repeatMode;
          Object.assign(set, routinePatch(cur, body));
          return set;
        },
        (cur) => routineImplied(cur, body),
      ),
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
      // Event rows (series, not occurrences: the calendar route expands them) whose series may
      // overlap [from, to): the first occurrence starts before `to` and the last one ends after
      // `from` (a series without an end always; a zero-length event at `from` counts).
      const { rows } = await sql<RowOf['event'] & { _start: string }>`
        ${liveFoldersCte(id)}
        select t.*, to_json(t.start_at) #>> '{}' as "_start" from events t
         where t.space_id = ${id} and ${activeInList('event')}
           and t.start_at < ${q.to}::timestamptz
           and (t.recurrence_end_at is null or t.recurrence_end_at > ${q.from}::timestamptz
                or t.start_at >= ${q.from}::timestamptz)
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
    const allDay = body.allDay === true;
    const fields = {
      allDay,
      startLocal: allDay ? null : body.startLocal!,
      endLocal: allDay ? null : body.endLocal!,
      startDate: allDay ? body.startDate! : null,
      endDate: allDay ? body.endDate! : null,
      timezone: body.timezone,
      rrule: body.rrule ?? null,
    };
    const derived = derivedColumns(fields);
    const row = await tx(me.id, async (trx) => {
      const { position, ...home } = await placeNew(trx, 'event', body);
      const row = await trx
        .insertInto('events')
        .values({
          space_id: body.spaceId,
          home: home.home,
          folder_id: home.folderId,
          title: body.title,
          description: body.description ?? '',
          all_day: allDay,
          start_local: fields.startLocal,
          end_local: fields.endLocal,
          start_date: fields.startDate,
          end_date: fields.endDate,
          timezone: fields.timezone,
          rrule: fields.rrule,
          ...derived,
          location: body.location ?? null,
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await linkNew(trx, 'event', row.id, body.linkTo);
      return row;
    });
    return reply.code(201).send(toEvent(row));
  });

  app.patch('/api/events/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateEventBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(
        trx,
        'event',
        id,
        body,
        FIELD_COLUMNS.event,
        toEvent,
        async (cur) => {
          const set: Record<string, unknown> = eventTimePatch(cur, body);
          if (body.title !== undefined) set.title = body.title;
          if (body.description !== undefined) set.description = body.description;
          if (body.location !== undefined) set.location = body.location;
          // f.3: strip the changed fields from every override, clear keys no longer occurrences;
          // keys someone else changed since baseVersion that this rewrites conflict (per key)
          const before = exceptionsOf(cur);
          const after = seriesExceptions(cur, body, seriesOf({ ...cur, ...set } as RowOf['event']));
          const mine = changedKeys(before, after);
          if (mine.length > 0) {
            const conflicts = await exceptionConflicts(trx, cur, body.baseVersion, mine);
            if (conflicts.length > 0) throw editConflict(toEvent(cur), conflicts);
            set.exceptions = JSON.stringify(after);
          }
          return set;
        },
        (cur) => eventImplied(cur, body),
      ),
    );
    return toEvent(row);
  });

  // "Only this event" (para-model f.3, i.5; EV-06 c2, c6); scopes following / all: step 8c (501)
  app.patch('/api/events/:id/occurrences/:key', async (request) => {
    const me = currentUser(request);
    const { id, key } = parse(OccurrenceParams, request.params);
    const body = parse(OccurrencePatchBody, request.body);
    const row = await tx(me.id, async (trx) => {
      if (body.scope !== 'this') {
        await lockLive(trx, 'event', id); // 404 not visible, 403 a viewer, then 501
        throw notImplemented();
      }
      return patchOccurrence(trx, id, key, body, toEvent);
    });
    return OccurrenceResult.parse({ event: toEvent(row) });
  });

  app.delete('/api/events/:id/occurrences/:key', async (request) => {
    const me = currentUser(request);
    const { id, key } = parse(OccurrenceParams, request.params);
    const q = parse(OccurrenceDeleteQuery, request.query);
    const row = await tx(me.id, async (trx) => {
      if (q.scope !== 'this') {
        await lockLive(trx, 'event', id); // 404 not visible, 403 a viewer, then 501
        throw notImplemented();
      }
      return cancelOccurrence(trx, id, key, q.baseVersion, toEvent);
    });
    return OccurrenceResult.parse({ event: toEvent(row) });
  });
}
