import type { DB } from '@organizer/db';
import {
  AreaLinksResponse,
  CreateLinkBody,
  EntityParams,
  ItemLinksResponse,
  Link,
  LinkBatchBody,
  LinkBatchResponse,
  LinkLogParams,
  ProjectLinksResponse,
  UndoLinkResponse,
  UpdateLinkBody,
  type LinkBatchResult,
  type ProjectStatus,
  type TaskStatus,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { addLink, moveLink, removeLink, toLink, undoLinkLog } from '../content/links.js';
import {
  activeInList,
  archivedInList,
  getLive,
  firstLineExpr,
  ITEM_KINDS,
  liveFoldersCte,
  parse,
  PATH,
  TABLE,
  type ItemKind,
} from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { ApiError, mapDbError } from '../errors.js';
import { checkPosition, switchableKindOf } from './content.js';
import { currentUser } from './me.js';

/**
 * Link routes (ADR-020, para-model.md i.1, i.2): add, batch, reorder, remove, undo a link log entry,
 * and the link lists of a project, an area and an item. Rules and permissions come from the database
 * (t5_link_check, RLS); every list shows only active ends (`activeInList`).
 */

interface LinkedRow {
  link_id: string;
  position: string;
  other: string | null;
  type: string;
  id: string;
  title: string;
  status: ProjectStatus | TaskStatus | null;
  version?: number | null;
  due_date?: string | null;
  repeat_rule?: string | null;
  assignee_id?: string | null;
  updated_at?: Date | string | null;
  starts_at?: Date | string | null;
  ends_at?: Date | string | null;
  all_day?: boolean | null;
  start_date?: string | null;
  deadline?: string | null;
  first_line?: string | null;
  home?: string | null;
}

const isoOf = (d: Date | string) => new Date(d).toISOString();

/** The optional per-kind summary fields of a linked end (only those the row has). */
function extras(r: LinkedRow) {
  const out: Record<string, unknown> = {};
  if (r.type === 'task') {
    out.dueDate = r.due_date ?? null;
    out.repeatRule = r.repeat_rule ?? null;
    out.assigneeId = r.assignee_id ?? null;
  }
  if (r.type === 'document' && r.updated_at) out.updatedAt = isoOf(r.updated_at);
  if (r.type === 'event' && r.starts_at && r.ends_at) {
    out.startsAt = isoOf(r.starts_at);
    out.endsAt = isoOf(r.ends_at);
    out.allDay = r.all_day === true;
    out.startDate = r.start_date ?? null;
  }
  if (r.type === 'project' && r.deadline !== undefined) out.deadline = r.deadline;
  if (r.type === 'inbox') out.firstLine = r.first_line ?? '';
  // items: their home (`inbox` for a configured, unsent item: the "In Inbox" marker, PR 13)
  if (r.home !== undefined && r.home !== null) out.home = r.home;
  return out;
}

const toLinked = (r: LinkedRow) => ({
  linkId: r.link_id,
  position: r.position,
  ...(r.other === null ? {} : { otherPosition: r.other }),
  type: r.type,
  id: r.id,
  title: r.title,
  ...(r.status === null ? {} : { status: r.status }),
  ...(r.version === null || r.version === undefined ? {} : { version: Number(r.version) }),
  ...extras(r),
});

/** Active items linked by `owner` (`project_id`, `area_id`), in the owner's order. */
async function linkedItems(
  trx: Transaction<DB>,
  spaceId: string,
  ownerCol: 'project_id' | 'area_id',
  ownerId: string,
): Promise<LinkedRow[]> {
  const part = (kind: ItemKind) => sql`
    select l.id as link_id, l.position, null::text as other, ${kind}::text as type, t.id, e.title,
           ${kind === 'task' ? sql`t.status::text` : sql`null::text`} as status,
           ${kind === 'task' ? sql`t.version` : sql`null::int`} as version,
           ${kind === 'task' ? sql`t.due_date::text` : sql`null::text`} as due_date,
           ${kind === 'task' ? sql`t.repeat_rule` : sql`null::text`} as repeat_rule,
           ${kind === 'task' ? sql`t.assignee_id` : sql`null::uuid`} as assignee_id,
           ${kind === 'document' ? sql`greatest(t.updated_at, coalesce(t.content_updated_at, t.updated_at))` : sql`t.updated_at`} as updated_at,
           ${kind === 'event' ? sql`t.start_at` : sql`null::timestamptz`} as starts_at,
           ${kind === 'event' ? sql`t.end_at` : sql`null::timestamptz`} as ends_at,
           ${kind === 'event' ? sql`t.all_day` : sql`null::boolean`} as all_day,
           ${kind === 'event' ? sql`t.start_date::text` : sql`null::text`} as start_date,
           ${kind === 'inbox' ? firstLineExpr('e') : sql`null::text`} as first_line,
           t.home::text as home
      from item_links l
      join ${sql.table(TABLE[kind])} t on t.id = l.item_id
      join entities e on e.id = t.id
     where ${sql.ref(`l.${ownerCol}`)} = ${ownerId} and ${activeInList(kind)}`;
  const { rows } = await sql<LinkedRow>`
    ${liveFoldersCte(spaceId)}
    select x.* from (${sql.join(
      ITEM_KINDS.map((k) => part(k)),
      sql` union all `,
    )}) x
    order by x.position collate "C", x.link_id`.execute(trx);
  return rows;
}

/**
 * How many item links of `owner` (`project_id`, `area_id`) are hidden because the item is archived
 * (itself or under an archived folder) and not in the trash.
 */
async function hiddenArchivedItems(
  trx: Transaction<DB>,
  spaceId: string,
  ownerCol: 'project_id' | 'area_id',
  ownerId: string,
): Promise<number> {
  const part = (kind: ItemKind) => sql`
    select count(*) as n
      from item_links l join ${sql.table(TABLE[kind])} t on t.id = l.item_id
     where ${sql.ref(`l.${ownerCol}`)} = ${ownerId} and ${archivedInList(kind)}`;
  const { rows } = await sql<{ n: number }>`
    ${liveFoldersCte(spaceId)}
    select coalesce(sum(x.n), 0)::int as n from (${sql.join(
      ITEM_KINDS.map((k) => part(k)),
      sql` union all `,
    )}) x`.execute(trx);
  return rows[0]?.n ?? 0;
}

/** Runs one batch entry in its own savepoint: its error becomes `{ error }`, never the whole call. */
async function entry(
  trx: Transaction<DB>,
  fn: () => Promise<LinkBatchResult>,
): Promise<LinkBatchResult> {
  await sql`savepoint link_batch_entry`.execute(trx);
  try {
    const result = await fn();
    await sql`release savepoint link_batch_entry`.execute(trx);
    return result;
  } catch (err) {
    await sql`rollback to savepoint link_batch_entry`.execute(trx);
    await sql`release savepoint link_batch_entry`.execute(trx);
    const api = err instanceof ApiError ? err : mapDbError(err);
    if (!api) throw err;
    return { error: api.code };
  }
}

export function registerLinkRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  const tx = <T>(userId: string, fn: (trx: Transaction<DB>) => Promise<T>) =>
    withUserTx(db, userId, fn);

  app.post('/api/links', async (request, reply) => {
    const me = currentUser(request);
    const body = parse(CreateLinkBody, request.body);
    checkPosition(body.position);
    const link = await tx(me.id, (trx) => addLink(trx, body.from, body.to, body.position));
    return reply.code(201).send(Link.parse(toLink(link)));
  });

  // Adds, then removes, each in its own savepoint (PA-07 c4: never all-or-nothing). A viewer gets
  // `forbidden` per entry.
  app.post('/api/links/batch', async (request) => {
    const me = currentUser(request);
    const body = parse(LinkBatchBody, request.body);
    const results = await tx(me.id, async (trx) => {
      const out: LinkBatchResult[] = [];
      for (const pair of body.add) {
        out.push(
          await entry(trx, async () => ({
            ok: true,
            link: toLink(await addLink(trx, pair.from, pair.to)),
          })),
        );
      }
      for (const id of body.remove) {
        out.push(
          await entry(trx, async () => {
            await removeLink(trx, id);
            return { ok: true };
          }),
        );
      }
      return out;
    });
    return LinkBatchResponse.parse({ results });
  });

  app.patch('/api/links/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateLinkBody, request.body);
    checkPosition(body.position);
    const link = await tx(me.id, (trx) => moveLink(trx, id, body.side, body.position));
    return Link.parse(toLink(link));
  });

  app.delete('/api/links/:id', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    await tx(me.id, (trx) => removeLink(trx, id));
    return reply.code(204).send();
  });

  app.post('/api/link-log/:logId/undo', async (request) => {
    const me = currentUser(request);
    const { logId } = parse(LinkLogParams, request.params);
    const link = await tx(me.id, (trx) => undoLinkLog(trx, logId));
    return UndoLinkResponse.parse({ link: link === null ? null : toLink(link) });
  });

  // ------------------------------------------------------------ link lists

  app.get('/api/projects/:id/links', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const result = await tx(me.id, async (trx) => {
      const project = await getLive(trx, 'project', id);
      const { rows: areas } = await sql<LinkedRow>`
        select pa.id as link_id, pa.project_position as position, pa.area_position as other,
               'area' as type, t.id, t.title, null::text as status
          from project_areas pa join areas t on t.id = pa.area_id
         where pa.project_id = ${id} and ${activeInList('area')}
         order by pa.project_position, pa.id`.execute(trx);
      const items = await linkedItems(trx, project.space_id, 'project_id', id);
      const { rows: hidden } = await sql<{ n: number }>`
        select count(*)::int as n from project_areas pa join areas t on t.id = pa.area_id
         where pa.project_id = ${id} and ${archivedInList('area')}`.execute(trx);
      const hiddenArchivedCount =
        (hidden[0]?.n ?? 0) + (await hiddenArchivedItems(trx, project.space_id, 'project_id', id));
      return { areas, items, hiddenArchivedCount };
    });
    return ProjectLinksResponse.parse({
      areas: result.areas.map(toLinked),
      items: result.items.map(toLinked),
      hiddenArchivedCount: result.hiddenArchivedCount,
    });
  });

  app.get('/api/areas/:id/links', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const result = await tx(me.id, async (trx) => {
      const area = await getLive(trx, 'area', id);
      const { rows: projects } = await sql<LinkedRow>`
        select pa.id as link_id, pa.area_position as position, pa.project_position as other,
               'project' as type, t.id, t.title, t.status::text as status,
               t.deadline::text as deadline
          from project_areas pa join projects t on t.id = pa.project_id
         where pa.area_id = ${id} and ${activeInList('project')}
         order by pa.area_position, pa.id`.execute(trx);
      const items = await linkedItems(trx, area.space_id, 'area_id', id);
      const { rows: hidden } = await sql<{ n: number }>`
        select count(*)::int as n from project_areas pa join projects t on t.id = pa.project_id
         where pa.area_id = ${id} and ${archivedInList('project')}`.execute(trx);
      const hiddenArchivedCount =
        (hidden[0]?.n ?? 0) + (await hiddenArchivedItems(trx, area.space_id, 'area_id', id));
      return { projects, items, hiddenArchivedCount };
    });
    return AreaLinksResponse.parse({
      projects: result.projects.map(toLinked),
      items: result.items.map(toLinked),
      hiddenArchivedCount: result.hiddenArchivedCount,
    });
  });

  // An item's home (with its folder path) and the active projects and areas it is linked to, in the
  // order they were linked.
  for (const kind of ITEM_KINDS) {
    app.get(`/api/${PATH[kind]}/:id/links`, async (request) => {
      const me = currentUser(request);
      const { id } = parse(EntityParams, request.params);
      const result = await tx(me.id, async (trx) => {
        const actualKind = kind === 'document' ? await switchableKindOf(trx, id) : kind;
        const item = await getLive(trx, actualKind, id);
        const { rows: path } = await sql<{ id: string; title: string }>`
          with recursive up as (
            select f.id, f.parent_id, f.title, 1 as depth from folders f
             where f.id = ${item.folder_id}::uuid
            union all
            select f.id, f.parent_id, f.title, up.depth + 1
              from folders f join up on f.id = up.parent_id
             where up.depth < 1000
          )
          select id, title from up order by depth desc`.execute(trx);
        // Chips (PA-09 c4): every project and area not in the trash, archived ones included with
        // `archived: true` (shown greyed); the space is live (the item is visible).
        const ends = (owner: 'project' | 'area') => sql<LinkedRow & { archived: boolean }>`
          select l.id as link_id, l.position, null::text as other, ${owner}::text as type, t.id,
                 t.title, ${owner === 'project' ? sql`t.status::text` : sql`null::text`} as status,
                 t.archived_at is not null as archived
            from item_links l join ${sql.table(TABLE[owner])} t on t.id = ${sql.ref(`l.${owner}_id`)}
           where l.item_id = ${id} and t.deleted_at is null
           order by l.created_at, l.id`;
        const { rows: projects } = await ends('project').execute(trx);
        const { rows: areas } = await ends('area').execute(trx);
        return { home: item.home, path, projects, areas };
      });
      const chip = (r: LinkedRow & { archived: boolean }) => ({
        ...toLinked(r),
        archived: r.archived,
      });
      return ItemLinksResponse.parse({
        home: { type: result.home, folderPath: result.path },
        projects: result.projects.map(chip),
        areas: result.areas.map(chip),
      });
    });
  }
}
