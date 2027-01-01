import type { DB } from '@organizer/db';
import {
  AreaRevision,
  CalendarEvent,
  CreateDocumentBody,
  CreateEventBody,
  CreateInboxEntryBody,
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
  OccurrenceDeleteResult,
  OccurrenceParams,
  OccurrencePatchBody,
  OccurrenceResult,
  FolderRevision,
  HistoryPage,
  InboxEntry,
  InboxEntryRevision,
  ItemRevision,
  ListQuery,
  MoveItemBody,
  ProjectRevision,
  RestoredArea,
  RestoredDocument,
  RestoredEvent,
  RestoredFolder,
  RestoredInboxEntry,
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
  UpdateInboxEntryBody,
  UpdateTaskBody,
  type ItemHome,
  type LinkTarget,
  DocumentRevisionContent,
  homeFitsKind,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type RawBuilder, type Transaction } from 'kysely';
import { z } from 'zod';
import { decodeCursor, toPage } from '../content/cursor.js';
import { addLink } from '../content/links.js';
import { restoreOtherKind, type ItemMappers } from '../content/kind-change.js';
import {
  getRevision,
  historyKey,
  listHistory,
  listRevisions,
  documentContentAt,
  restoreVersion,
  toHistoryEntry,
  toSummary,
  type RevisionRow,
} from '../content/history.js';
import { derivedColumns, EVENT_FIELD_COLUMNS, localOf, writeDerivedOf } from '../content/events.js';
import { deleteSeriesScope, patchSeries, patchSeriesScope } from '../content/series.js';
import { cancelOccurrence, patchOccurrence } from '../content/occurrences.js';
import { isValidPosition } from '../content/position.js';
import { checkRoutineDate, ruleSetup, STATUS_COLUMNS, todayOf } from '../content/routines.js';
import { listTasks } from '../content/tasks-list.js';
import { toArea, toFolder, toProject } from '../content/para-map.js';
import {
  activeInList,
  appendPosition,
  getLive,
  insertItemEntity,
  kindHome,
  storedHome,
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
import { forbidden, invalidPosition, invalidRequest, notFound } from '../errors.js';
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
  DocumentMeta.parse({
    ...base(r),
    ...homeOf(r),
    title: r.title,
    description: r.description ?? '',
    position: r.position,
  });

/** Any live switchable item (document, task, event, inbox) mapped to DocumentMeta for the document editor. */
export const toDocumentMeta = (r: RowOf[ItemKind], kind?: ItemKind): DocumentMeta =>
  DocumentMeta.parse({
    ...base(r),
    ...homeOf(r),
    title: r.title,
    description: r.description ?? '',
    position: 'position' in r ? r.position : 'a0',
    ...(kind && kind !== 'document' ? { entityKind: kind } : {}),
  });

/** Resolves the live switchable kind of `id`, or throws 404 if not found / not a switchable item. */
export async function switchableKindOf(trx: Transaction<DB>, id: string): Promise<ItemKind> {
  const { rows } = await sql<{ kind: string }>`
    select kind::text as kind from entities
     where id = ${id} and kind in ('document', 'task', 'event', 'inbox')`.execute(trx);
  const k = rows[0]?.kind;
  if (k === 'document' || k === 'task' || k === 'event' || k === 'inbox') return k;
  throw notFound();
}

export const toTask = (r: RowOf['task']): Task =>
  Task.parse({
    ...base(r),
    ...homeOf(r),
    title: r.title,
    description: r.description,
    status: r.status,
    done: r.status === 'done',
    completedAt: isoOrNull(r.completed_at),
    // a revision snapshot written before the column existed has no completed_by key
    completedBy: r.completed_by ?? null,
    // a `date`: pg returns it as `YYYY-MM-DD` (createDb), as does a revision snapshot
    dueDate: r.due_date,
    assigneeId: r.assignee_id,
    priority: r.priority,
    position: r.position,
    repeatRule: r.repeat_rule,
    repeatStart: r.repeat_start,
    repeatMode: r.repeat_mode,
    repeatCount: r.repeat_count,
    completionsCount: Number(r.completions_count ?? 0),
    lastCompletedAt: isoOrNull(r.last_completed_at ?? null),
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

/**
 * An inbox entry (capture-classify.md 4): always in the Inbox, no folder; title (may be empty) and
 * plain text. Also maps a revision snapshot.
 */
export const toInboxEntry = (r: RowOf['inbox']): InboxEntry =>
  InboxEntry.parse({
    ...base(r),
    home: 'inbox',
    folderId: null,
    title: r.title,
    // Old-shape revision snapshots (before 0012) stored `text` instead of `description`
    description: r.description ?? (r as unknown as { text?: string }).text ?? '',
  });

/** The mappers of the item kinds (type change, cross-kind restore). */
const ITEM_MAPPERS: ItemMappers = {
  document: toDocument,
  task: toTask,
  event: toEvent,
  inbox: toInboxEntry,
};

/** An item's revision list page (`listRevisions` of every kind): each summary in its own kind. */
export const itemRevisionsPage = (rows: RevisionRow[], limit: number) =>
  RevisionsPage.parse(
    toPage(
      rows,
      limit,
      (r) => toSummary(r.entity_type ?? 'document', r),
      (r) => [r.version],
    ),
  );

/**
 * One revision of an item in the shape of the snapshot's own kind plus `entityKind` (capture-classify.md
 * 7): never content, ydoc, plain_text or search (the kind's mapper).
 */
export function itemRevisionDetail(rev: RevisionRow) {
  const k = rev.entity_type as ItemKind;
  const map = ITEM_MAPPERS[k] as (row: RowOf[ItemKind]) => unknown;
  return ItemRevision.parse({
    ...toSummary(k, rev),
    snapshot: map(rev.snapshot as unknown as RowOf[ItemKind]),
  });
}

/** API field of a PATCH body → the columns it writes (for the conflict check). */
export const FIELD_COLUMNS = {
  document: { title: ['title'], description: ['description'] },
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
  event: EVENT_FIELD_COLUMNS,
  inbox: { title: ['title'], description: ['description'] },
} as const satisfies Record<ItemKind, Record<string, readonly string[]>>;

/**
 * The rule columns a task PATCH writes (TK-09, para-model e.1): `repeatRule: null` stops repeating (due
 * date and start kept). A rule newly set or changed goes through `ruleSetup`: `repeatStart` from the body,
 * else the due date (given or stored; with none, the rule's first date from `today`, which also becomes
 * the due date). A new `repeatStart` alone under the current rule is checked the same way. With a rule,
 * `repeatStart: null` is 400, and a new `dueDate` must lie in the routine window (`checkRoutineDate`).
 * `repeatStart` without any rule is stored as given.
 */
function routinePatch(
  cur: RowOf['task'],
  body: UpdateTaskBody,
  nowMs: number,
): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  const today = todayOf(body, nowMs);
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

/** 400 invalid_position unless `position` is absent or a valid fractional-index key. */
export function checkPosition(position: string | undefined): void {
  if (position !== undefined && !isValidPosition(position)) throw invalidPosition();
}

// Cursor shapes: the sort key of the last item on the page.
const PosCursor = z.tuple([z.string(), z.uuid()]);
const TimeCursor = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);
export const VersionCursor = z.tuple([z.number().int().min(1).max(2147483647)]);
/** Container history: `created_at` (UTC, microseconds), 0 revision / 1 link entry, version or log id. */
const HistoryCursor = z.tuple([
  z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
  z.union([z.literal(0), z.literal(1)]),
  z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
]);

const cond = (enabled: boolean, fragment: () => RawBuilder<unknown>) =>
  enabled ? sql`and ${fragment()}` : sql``;

const INBOX: Home = { home: 'inbox', folderId: null };

/** The typed item kinds (documents, tasks, events): placed and moved between homes; inbox entries never move. */
type TypedKind = Exclude<ItemKind, 'inbox'>;

/**
 * The home a create or move body asks for (b.5, b.6, capture-classify.md 3): a document's folder
 * (`folderId`), the Resources root (`home: "resources"`), the Inbox (`home: "inbox"`), a task's Tasks
 * or an event's Calendar (its own home), else `fallback` (create: the kind's home; move: the current
 * home). A document's `folderId` of null counts as absent. A task or event with a `folderId` (also
 * null) or a home that is not the Inbox or its own, a document with `tasks` / `calendar`: 400.
 */
export function requestedHome(
  kind: TypedKind,
  body: { home?: ItemHome; folderId?: string | null },
  fallback: Home,
): Home {
  if (!homeFitsKind(kind, body)) throw invalidRequest();
  if (typeof body.folderId === 'string') return { home: 'resources', folderId: body.folderId };
  if (body.home === 'inbox') return INBOX;
  if (body.home !== undefined) return { home: body.home, folderId: null };
  return fallback;
}

/**
 * Where a new item goes and its position (b.6), in the caller's transaction: the space must be live
 * (404); a folder must be visible (404), of the space (422 cross_space) and live (409 parent_trashed).
 * No place (with or without `linkTo`): the kind's home (ADR-037: document the Resources root, task
 * Tasks, event the Calendar). Position: the client's (validated before), or after the last sibling of
 * that home.
 */
async function placeNew(
  trx: Transaction<DB>,
  kind: TypedKind,
  body: {
    spaceId: string;
    home?: ItemHome;
    folderId?: string | null;
    position?: string;
    linkTo?: readonly LinkTarget[];
  },
): Promise<Home & { position: string }> {
  await requireLiveSpace(trx, body.spaceId);
  const home = requestedHome(kind, body, kindHome(kind));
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
 * `POST /api/<item>/:id/move` (b.5): to the Inbox, the Resources root or a folder (documents), Tasks or
 * the Calendar (its own kind only), or a new position in the current home. No `baseVersion`: the last write wins. A new home without a position appends after
 * its last sibling; the same home without one keeps the position. The update writes a revision (the
 * entity triggers). 404 not visible, 403 viewer, 409 parent_trashed, 422 cross_space.
 */
export async function moveItem<K extends TypedKind>(
  trx: Transaction<DB>,
  kind: K,
  id: string,
  body: MoveItemBody,
): Promise<RowOf[K]> {
  const row = await lockLive(trx, kind, id);
  const target = requestedHome(kind, body, storedHome(row));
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
  return { ...rows[0], title: row.title, description: row.description };
}

/**
 * Documents, tasks and events (metadata), and the common routes (get, delete, restore, history) of
 * every content kind; projects, areas, folders and the Inbox and Resources lists are in `para.ts`.
 * Visibility and write permission come from RLS;
 * trash, conflict and position rules are described in CLAUDE.md (Auth) and content/store.ts.
 */
/** `now`: the server's clock for the `today` check and default of tasks (default `Date.now`). */
export function registerContentRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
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
    ['inbox', 'inbox-entries', toInboxEntry, InboxEntryRevision, RestoredInboxEntry],
  ] as const;
  for (const [kind, path, toApi, Detail, Restored] of routes) {
    const map = toApi as (row: RowOf[Kind]) => unknown;
    app.get(`/api/${path}/:id`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      if (kind === 'document') {
        const { row, actualKind } = await tx(me.id, async (trx) => {
          const actualKind = await switchableKindOf(trx, id);
          return { row: await getLive(trx, actualKind, id), actualKind };
        });
        return toDocumentMeta(row, actualKind);
      }
      return map(await tx(me.id, (trx) => getLive(trx, kind, id)));
    });
    app.delete(`/api/${path}/:id`, async (request, reply) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      await tx(me.id, async (trx) => {
        const actualKind = kind === 'document' ? await switchableKindOf(trx, id) : kind;
        return trashRow(trx, actualKind, id);
      });
      return reply.code(204).send();
    });
    // Out of the trash; items accept `{ toInbox: true }` (into the Inbox instead of their folder, d.2).
    app.post(`/api/${path}/:id/restore`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const body = parse(RestoreBody, request.body ?? {});
      if (kind === 'document') {
        const { row, actualKind } = await tx(me.id, async (trx) => {
          const actualKind = await switchableKindOf(trx, id);
          return { row: await restoreRow(trx, actualKind, id, body.toInbox === true), actualKind };
        });
        return toDocumentMeta(row, actualKind);
      }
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
      // an item: every revision of the id, of every kind it had (capture-classify.md 7)
      const rows = await tx(me.id, async (trx) => {
        const actualKind = kind === 'document' ? await switchableKindOf(trx, id) : kind;
        await getLive(trx, actualKind, id);
        return listRevisions(trx, null, id, after?.[0], q.limit + 1);
      });
      return itemRevisionsPage(rows, q.limit);
    });
    app.get(`/api/${path}/:id/revisions/:version`, async (request) => {
      const me = currentUser(request);
      const { id, version } = parse(RevisionParams, request.params);
      const item = kind !== 'project' && kind !== 'area' && kind !== 'folder';
      const rev = await tx(me.id, async (trx) => {
        const actualKind = kind === 'document' ? await switchableKindOf(trx, id) : kind;
        await getLive(trx, actualKind, id);
        return getRevision(trx, item ? null : kind, id, version);
      });
      // an item: the snapshot in its own kind's shape, also a kind the item no longer has
      if (item) return itemRevisionDetail(rev);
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
      // a snapshot of another kind (capture-classify.md 7): a type change, into the Inbox, answered
      // in the snapshot's kind's shape with `movedToInbox: true`
      if (kind === 'document' || kind === 'task' || kind === 'event' || kind === 'inbox') {
        const other = await tx(me.id, (trx) =>
          restoreOtherKind(trx, kind, id, version, baseVersion, ITEM_MAPPERS),
        );
        if (other !== null) {
          const shape = {
            document: RestoredDocument,
            task: RestoredTask,
            event: RestoredEvent,
            inbox: RestoredInboxEntry,
          }[other.kind];
          const toOther = ITEM_MAPPERS[other.kind] as (row: RowOf[ItemKind]) => unknown;
          return shape.parse({ ...(toOther(other.row) as object), movedToInbox: true });
        }
      }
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

  // A document's text as of a version (history preview; any member). Read only: the content restore
  // goes through the co-editing server (ADR-018).
  app.get('/api/documents/:id/revisions/:version/content', async (request) => {
    const me = currentUser(request);
    const { id, version } = parse(RevisionParams, request.params);
    const content = await tx(me.id, async (trx) => {
      const actualKind = await switchableKindOf(trx, id);
      await getLive(trx, actualKind, id);
      return documentContentAt(trx, id, version);
    });
    return DocumentRevisionContent.parse({ version, content });
  });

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
        select t.*, e.title, e.description from documents t join entities e on e.id = t.id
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
      const id = await insertItemEntity(
        trx,
        'document',
        body.spaceId,
        body.title,
        body.description ?? '',
      );
      const row = await trx
        .insertInto('documents')
        .values({
          id,
          space_id: body.spaceId,
          home: place.home,
          folder_id: place.folderId,
          position: place.position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await linkNew(trx, 'document', row.id, body.linkTo);
      return { ...row, title: body.title, description: body.description ?? '' };
    });
    return reply.code(201).send(toDocument(row));
  });

  app.patch('/api/documents/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateDocumentBody, request.body);
    const row = await tx(me.id, async (trx) => {
      const actualKind = await switchableKindOf(trx, id);
      return patchRow(
        trx,
        actualKind,
        id,
        body,
        FIELD_COLUMNS[actualKind],
        toDocumentMeta as (r: RowOf[typeof actualKind]) => unknown,
        async () => {
          const set: Record<string, unknown> = {};
          if (body.title !== undefined) set.title = body.title;
          if (body.description !== undefined) set.description = body.description;
          return set;
        },
      );
    });
    return toDocumentMeta(row);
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
    const today = todayOf(body, now());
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
      const id = await insertItemEntity(
        trx,
        'task',
        body.spaceId,
        body.title,
        body.description ?? '',
      );
      const row = await trx
        .insertInto('tasks')
        .values({
          id,
          space_id: body.spaceId,
          home: home.home,
          folder_id: home.folderId,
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
      return { ...row, title: body.title, description: body.description ?? '' };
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
          Object.assign(set, routinePatch(cur, body, now()));
          return set;
        },
        (cur) => routineImplied(cur, body),
      ),
    );
    return toTask(row);
  });

  // ------------------------------------------------------------ inbox entries

  // Capture (capture-classify.md 4, 5.1): always into the Inbox (`home`, `folderId` 400). `linkTo`
  // (projects and areas, decided 2026-12-28): links added in the same transaction, the entry stays in
  // the Inbox; any invalid target (404, 422 cross_space, 409) fails the whole create.
  app.post('/api/inbox-entries', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateInboxEntryBody, request.body);
    const row = await tx(me.id, async (trx) => {
      await requireLiveSpace(trx, body.spaceId);
      const position = await appendPosition(trx, 'inbox', body.spaceId, INBOX);
      const title = body.title ?? '';
      const description = body.description ?? '';
      const id = await insertItemEntity(trx, 'inbox', body.spaceId, title, description);
      const row = await trx
        .insertInto('inbox_entries')
        .values({
          id,
          space_id: body.spaceId,
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await linkNew(trx, 'inbox', row.id, body.linkTo);
      return { ...row, title, description };
    });
    return reply.code(201).send(toInboxEntry(row));
  });

  app.patch('/api/inbox-entries/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateInboxEntryBody, request.body);
    const row = await tx(me.id, (trx) =>
      patchRow(trx, 'inbox', id, body, FIELD_COLUMNS.inbox, toInboxEntry, async () => {
        const set: Record<string, unknown> = {};
        if (body.title !== undefined) set.title = body.title;
        if (body.description !== undefined) set.description = body.description;
        return set;
      }),
    );
    return toInboxEntry(row);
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
        select t.*, e.title, e.description, to_json(t.start_at) #>> '{}' as "_start" from events t join entities e on e.id = t.id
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
      const id = await insertItemEntity(
        trx,
        'event',
        body.spaceId,
        body.title,
        body.description ?? '',
      );
      const row = await trx
        .insertInto('events')
        .values({
          id,
          space_id: body.spaceId,
          home: home.home,
          folder_id: home.folderId,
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
      return { ...row, title: body.title, description: body.description ?? '' };
    });
    return reply.code(201).send(toEvent(row));
  });

  app.patch('/api/events/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateEventBody, request.body);
    return toEvent(await tx(me.id, (trx) => patchSeries(trx, id, body, toEvent)));
  });

  // Occurrence scopes (para-model f.3, f.4, i.5; EV-06 c2–c4, c6, c8): `this` an override of one
  // occurrence; `all` the series PATCH; `following` splits the series at the occurrence.
  app.patch('/api/events/:id/occurrences/:key', async (request) => {
    const me = currentUser(request);
    const { id, key } = parse(OccurrenceParams, request.params);
    const body = parse(OccurrencePatchBody, request.body);
    const out = await tx(me.id, async (trx) => {
      if (body.scope === 'this') {
        return { event: await patchOccurrence(trx, id, key, body, toEvent), newSeries: null };
      }
      return patchSeriesScope(trx, id, key, body, toEvent);
    });
    return OccurrenceResult.parse({
      event: toEvent(out.event),
      ...(out.newSeries ? { newSeries: toEvent(out.newSeries) } : {}),
    });
  });

  app.delete('/api/events/:id/occurrences/:key', async (request) => {
    const me = currentUser(request);
    const { id, key } = parse(OccurrenceParams, request.params);
    const q = parse(OccurrenceDeleteQuery, request.query);
    const row = await tx(me.id, (trx) =>
      q.scope === 'this'
        ? cancelOccurrence(trx, id, key, q.baseVersion, toEvent)
        : deleteSeriesScope(trx, id, key, q.scope, q.baseVersion, toEvent),
    );
    return OccurrenceDeleteResult.parse({ event: row === null ? null : toEvent(row) });
  });
}
