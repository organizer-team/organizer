import type { DB } from '@organizer/db';
import {
  CreateEntityBody,
  EntityListQuery,
  EntityListResponse,
  EntityVersionBody,
  ListQuery,
  MoveEntityBody,
  PatchEntityBody,
  RegistryEntity,
  RestoreRevisionBody,
  Revision,
  RevisionContentResponse,
  RevisionsResponse,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { archived, invalidPosition, invalidRequest, notFound } from '../errors.js';
import { requestedFields } from '../content/conflict.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import {
  eventClearColumns,
  eventCreateColumns,
  eventPatchColumns,
  writeDerivedOf,
} from '../content/events.js';
import { isValidPosition, positionAfter } from '../content/position.js';
import {
  checkRegistryVersion,
  isoRequired,
  lockRegistryRow,
  requireLiveSpace,
  toRegistryEntity,
} from '../content/registry.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });
const EntityIdParams = z.object({ id: z.uuid() });
const RevisionParams = z.object({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
});

const EntityCursor = z.tuple([z.string(), z.uuid()]);
const RevisionCursor = z.tuple([z.number().int()]);

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) throw invalidRequest();
  return res.data;
}

async function createInitialTaskInstance(
  trx: Transaction<DB>,
  spaceId: string,
  entityId: string,
  userId: string,
  dueDate: string | null,
  defaultAssigneeIds: readonly string[],
): Promise<void> {
  const defaultStatus = await trx
    .selectFrom('task_statuses')
    .select('id')
    .where('space_id', '=', spaceId)
    .where('is_default', '=', true)
    .executeTakeFirst();
  if (!defaultStatus) throw invalidRequest();

  const inst = await trx
    .insertInto('task_instances')
    .values({
      space_id: spaceId,
      entity_id: entityId,
      status_id: defaultStatus.id,
      occurrence_index: 0,
      due_date: dueDate,
    })
    .returning('id')
    .executeTakeFirstOrThrow();

  if (defaultAssigneeIds.length > 0) {
    const members = await trx
      .selectFrom('space_members')
      .select('user_id')
      .where('space_id', '=', spaceId)
      .where('user_id', 'in', [...defaultAssigneeIds])
      .execute();
    if (members.length > 0) {
      await trx
        .insertInto('task_instance_assignees')
        .values(
          members.map((m) => ({
            space_id: spaceId,
            instance_id: inst.id,
            user_id: m.user_id,
          })),
        )
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
  }
}

export function registerContentRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  // GET /api/spaces/:spaceId/entities
  app.get('/api/spaces/:spaceId/entities', async (request) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const query = parseOrThrow(EntityListQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, EntityCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      let q = trx
        .selectFrom('registry')
        .selectAll()
        .where('space_id', '=', spaceId)
        .where('deleted_at', 'is', null);

      if (!query.includeArchived) {
        q = q.where('archived_at', 'is', null);
      }
      if (query.parentId === 'root') {
        q = q.where('parent_id', 'is', null);
      } else if (query.parentId !== undefined) {
        q = q.where('parent_id', '=', query.parentId);
      }
      if (query.paraRole !== undefined) {
        q = q.where('para_role', '=', query.paraRole);
      }
      if (query.isTask !== undefined) {
        q = q.where('is_task', '=', query.isTask);
      }
      if (query.hasEvent !== undefined) {
        q = query.hasEvent
          ? q.where('calendar_id', 'is not', null)
          : q.where('calendar_id', 'is', null);
      }
      if (query.hasDoc !== undefined) {
        q = q.where('has_doc', '=', query.hasDoc);
      }
      if (cursor) {
        const [pos, id] = cursor;
        q = q.where((eb) =>
          eb.or([eb('position', '>', pos), eb.and([eb('position', '=', pos), eb('id', '>', id)])]),
        );
      }

      const rows = await q
        .orderBy('position', 'asc')
        .orderBy('id', 'asc')
        .limit(query.limit + 1)
        .execute();

      return EntityListResponse.parse(
        toPage(rows, query.limit, toRegistryEntity, (r) => [r.position, r.id]),
      );
    });
  });

  // POST /api/spaces/:spaceId/entities
  app.post('/api/spaces/:spaceId/entities', async (request, reply) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const body = parseOrThrow(CreateEntityBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    const entity = await withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      let position = body.position;
      if (position === undefined) {
        let lastQ = trx
          .selectFrom('registry')
          .select('position')
          .where('space_id', '=', spaceId)
          .where('deleted_at', 'is', null);
        if (body.parentId) {
          lastQ = lastQ.where('parent_id', '=', body.parentId);
        } else {
          lastQ = lastQ.where('parent_id', 'is', null);
        }
        const last = await lastQ.orderBy('position', 'desc').limit(1).executeTakeFirst();
        position = positionAfter(last?.position ?? null);
      }

      const paraRole = body.paraRole ?? 'inbox';
      const isTask = body.isTask ?? Boolean(body.task);
      const eventCols = body.event ? eventCreateColumns(body.event) : {};

      const values: Record<string, unknown> = {
        space_id: spaceId,
        parent_id: body.parentId ?? null,
        para_role: paraRole,
        title: body.title,
        description: body.description ?? '',
        position,
        column: body.column ?? 0,
        is_task: isTask,
        ...eventCols,
      };

      if (isTask && body.task) {
        if (body.task.defaultAssigneeIds !== undefined) {
          values.default_assignee_ids = body.task.defaultAssigneeIds;
        }
        if (body.task.repeatRule !== undefined) values.repeat_rule = body.task.repeatRule;
        if (body.task.repeatStart !== undefined) values.repeat_start = body.task.repeatStart;
        if (body.task.repeatMode !== undefined) values.repeat_mode = body.task.repeatMode;
      }

      if (paraRole === 'project') {
        values.project_status = body.project?.projectStatus ?? 'active';
        if (body.project?.deadline !== undefined) values.deadline = body.project.deadline;
      }

      const row = await trx
        .insertInto('registry')
        .values(values as never)
        .returningAll()
        .executeTakeFirstOrThrow();

      if (isTask) {
        await createInitialTaskInstance(
          trx,
          spaceId,
          row.id,
          request.user!.id,
          body.dueDate ?? null,
          row.default_assignee_ids ?? [],
        );
      }

      return toRegistryEntity(row);
    });

    return reply.code(201).send(entity);
  });

  // GET /api/entities/:id
  app.get('/api/entities/:id', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    return withUserTx(db, request.user!.id, async (trx) => {
      const row = await trx
        .selectFrom('registry')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row) throw notFound();
      return toRegistryEntity(row);
    });
  });

  // PATCH /api/entities/:id
  app.patch('/api/entities/:id', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const body = parseOrThrow(PatchEntityBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      if (cur.deleted_at !== null) throw notFound();
      if (cur.archived_at !== null) throw archived();

      const reqFields = requestedFields(body as unknown as Record<string, unknown>);
      await checkRegistryVersion(trx, cur, body.baseVersion, reqFields);

      const set: Record<string, unknown> = {};
      if (body.title !== undefined) set.title = body.title;
      if (body.description !== undefined) set.description = body.description;
      if (body.parentId !== undefined) set.parent_id = body.parentId;
      if (body.paraRole !== undefined) set.para_role = body.paraRole;
      if (body.position !== undefined) set.position = body.position;
      if (body.column !== undefined) set.column = body.column;

      const nextIsTask = body.isTask ?? cur.is_task;
      if (body.isTask !== undefined) set.is_task = body.isTask;
      if (body.task === null) {
        set.is_task = false;
        set.default_assignee_ids = [];
        set.repeat_rule = null;
        set.repeat_start = null;
        set.repeat_mode = 'by_schedule';
      } else if (body.task !== undefined) {
        if (body.task.defaultAssigneeIds !== undefined) {
          set.default_assignee_ids = body.task.defaultAssigneeIds;
        }
        if (body.task.repeatRule !== undefined) set.repeat_rule = body.task.repeatRule;
        if (body.task.repeatStart !== undefined) set.repeat_start = body.task.repeatStart;
        if (body.task.repeatMode !== undefined) set.repeat_mode = body.task.repeatMode;
      }

      if (body.event === null) {
        Object.assign(set, eventClearColumns());
      } else if (body.event !== undefined) {
        if (cur.calendar_id === null) {
          if (!body.event.calendarId) throw invalidRequest();
          Object.assign(
            set,
            eventCreateColumns({
              ...body.event,
              calendarId: body.event.calendarId,
            }),
          );
        } else {
          Object.assign(set, eventPatchColumns(cur, body.event));
        }
      }

      if (body.project === null) {
        set.project_status = null;
        set.deadline = null;
      } else if (body.project !== undefined) {
        if (body.project.projectStatus !== undefined) {
          set.project_status = body.project.projectStatus;
        }
        if (body.project.deadline !== undefined) {
          set.deadline = body.project.deadline;
        }
      }

      if (Object.keys(set).length === 0) {
        return toRegistryEntity(cur);
      }

      const updated = await trx
        .updateTable('registry')
        .set(set as never)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();

      // If entity just became a task and has no instances yet, create the initial one.
      if (!cur.is_task && nextIsTask) {
        const existing = await trx
          .selectFrom('task_instances')
          .select('id')
          .where('entity_id', '=', id)
          .limit(1)
          .executeTakeFirst();
        if (!existing) {
          await createInitialTaskInstance(
            trx,
            updated.space_id,
            updated.id,
            request.user!.id,
            null,
            updated.default_assignee_ids ?? [],
          );
        }
      }

      return toRegistryEntity(updated);
    });
  });

  // POST /api/entities/:id/move
  app.post('/api/entities/:id/move', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const body = parseOrThrow(MoveEntityBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      if (cur.deleted_at !== null) throw notFound();
      if (cur.archived_at !== null) throw archived();

      const reqFields = requestedFields(body as unknown as Record<string, unknown>);
      await checkRegistryVersion(trx, cur, body.baseVersion, reqFields);

      const set: Record<string, unknown> = {};
      if (body.parentId !== undefined) set.parent_id = body.parentId;
      if (body.paraRole !== undefined) set.para_role = body.paraRole;
      if (body.position !== undefined) set.position = body.position;
      if (body.column !== undefined) set.column = body.column;

      if (Object.keys(set).length === 0) return toRegistryEntity(cur);

      const updated = await trx
        .updateTable('registry')
        .set(set as never)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRegistryEntity(updated);
    });
  });

  // POST /api/entities/:id/archive
  app.post('/api/entities/:id/archive', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const body = parseOrThrow(EntityVersionBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      if (cur.deleted_at !== null) throw notFound();
      await checkRegistryVersion(trx, cur, body.baseVersion, ['archivedAt'], true);
      if (cur.archived_at !== null) return toRegistryEntity(cur);

      const updated = await trx
        .updateTable('registry')
        .set({ archived_at: sql`now()` })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRegistryEntity(updated);
    });
  });

  // POST /api/entities/:id/unarchive
  app.post('/api/entities/:id/unarchive', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const body = parseOrThrow(EntityVersionBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      if (cur.deleted_at !== null) throw notFound();
      await checkRegistryVersion(trx, cur, body.baseVersion, ['archivedAt'], true);
      if (cur.archived_at === null) return toRegistryEntity(cur);

      const updated = await trx
        .updateTable('registry')
        .set({ archived_at: null })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRegistryEntity(updated);
    });
  });

  // POST /api/entities/:id/delete (soft delete)
  app.post('/api/entities/:id/delete', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const body = parseOrThrow(EntityVersionBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      await checkRegistryVersion(trx, cur, body.baseVersion, ['deletedAt'], true);
      if (cur.deleted_at !== null) return toRegistryEntity(cur);

      const updated = await trx
        .updateTable('registry')
        .set({ deleted_at: sql`now()` })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRegistryEntity(updated);
    });
  });

  // POST /api/entities/:id/restore
  app.post('/api/entities/:id/restore', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const body = parseOrThrow(EntityVersionBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      await checkRegistryVersion(trx, cur, body.baseVersion, ['deletedAt'], true);
      if (cur.deleted_at === null) return toRegistryEntity(cur);

      const updated = await trx
        .updateTable('registry')
        .set({ deleted_at: null })
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRegistryEntity(updated);
    });
  });

  // POST /api/entities/:id/delete-forever
  app.post('/api/entities/:id/delete-forever', async (request, reply) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    await withUserTx(db, request.user!.id, async (trx) => {
      await sql`select delete_forever('registry'::entity_type, ${id}::uuid)`.execute(trx);
    });
    return reply.code(204).send();
  });

  // GET /api/entities/:id/revisions
  app.get('/api/entities/:id/revisions', async (request) => {
    const { id } = parseOrThrow(EntityIdParams, request.params);
    const query = parseOrThrow(ListQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, RevisionCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      const exists = await trx
        .selectFrom('registry')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!exists) throw notFound();

      let q = trx
        .selectFrom('revisions')
        .selectAll()
        .where('entity_type', '=', 'registry')
        .where('entity_id', '=', id);
      if (cursor) {
        q = q.where('version', '<', cursor[0]);
      }

      const rows = await q
        .orderBy('version', 'desc')
        .limit(query.limit + 1)
        .execute();

      return RevisionsResponse.parse(
        toPage(
          rows,
          query.limit,
          (r) =>
            Revision.parse({
              id: String(r.id),
              spaceId: r.space_id,
              entityType: r.entity_type,
              entityId: r.entity_id,
              version: r.version,
              op: r.op,
              source: r.source,
              changedFields: r.changed_fields ?? [],
              snapshot: (r.snapshot as Record<string, unknown>) ?? {},
              authorIds: r.author_ids ?? [],
              contributorIds: r.contributor_ids ?? [],
              createdBy: r.created_by,
              createdAt: isoRequired(r.created_at),
              restoredFrom: r.restored_from,
              undidVersion: r.undid_version,
            }),
          (r) => [r.version],
        ),
      );
    });
  });

  // GET /api/entities/:id/revisions/:version/content
  app.get('/api/entities/:id/revisions/:version/content', async (request) => {
    const { id, version } = parseOrThrow(RevisionParams, request.params);
    return withUserTx(db, request.user!.id, async (trx) => {
      const row = await trx
        .selectFrom('revisions')
        .select(['entity_id', 'version', 'content'])
        .where('entity_type', '=', 'registry')
        .where('entity_id', '=', id)
        .where('version', '=', version)
        .executeTakeFirst();
      if (!row) throw notFound();
      return RevisionContentResponse.parse({
        entityId: row.entity_id,
        version: row.version,
        content: row.content,
      });
    });
  });

  // POST /api/entities/:id/revisions/:version/restore
  app.post('/api/entities/:id/revisions/:version/restore', async (request) => {
    const { id, version } = parseOrThrow(RevisionParams, request.params);
    const body = parseOrThrow(RestoreRevisionBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      if (cur.archived_at !== null) throw archived();
      await checkRegistryVersion(trx, cur, body.baseVersion, ['version'], true);

      const rev = await trx
        .selectFrom('revisions')
        .select('snapshot')
        .where('entity_type', '=', 'registry')
        .where('entity_id', '=', id)
        .where('version', '=', version)
        .executeTakeFirst();
      if (!rev) throw notFound();

      await writeDerivedOf(trx, id, (rev.snapshot as Record<string, unknown>) ?? {});
      await sql`select restore_revision('registry'::entity_type, ${id}::uuid, ${version}::int)`.execute(
        trx,
      );

      const updated = await trx
        .selectFrom('registry')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow();
      return RegistryEntity.parse(toRegistryEntity(updated));
    });
  });
}
