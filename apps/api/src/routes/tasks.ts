import type { DB, TaskInstances, TaskStatuses, TaskTimeLogs } from '@organizer/db';
import { nextAfter, nextFromCompletion, parseRule } from '@organizer/rules';
import {
  CompleteTaskInstanceBody,
  CreateTaskStatusBody,
  CreateTaskTimeLogBody,
  ListQuery,
  PatchTaskInstanceBody,
  PatchTaskStatusBody,
  PatchTaskTimeLogBody,
  TaskExecutionLog,
  TaskExecutionLogsQuery,
  TaskExecutionLogsResponse,
  TaskInstance,
  TaskInstancesQuery,
  TaskInstancesResponse,
  TaskStatus,
  TaskStatusesResponse,
  TaskTimeLog,
  TaskTimeLogsQuery,
  TaskTimeLogsResponse,
  UndoTaskInstanceBody,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { editConflict, invalidPosition, invalidRequest, notFound } from '../errors.js';
import { decodeCursor, toPage } from '../content/cursor.js';
import { isValidPosition, positionAfter } from '../content/position.js';
import { iso, isoRequired, requireLiveSpace } from '../content/registry.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });
const IdParams = z.object({ id: z.uuid() });
const InstanceIdParams = z.object({ instanceId: z.uuid() });
const LogIdParams = z.object({ logId: z.uuid() });

const InstanceCursor = z.tuple([z.string(), z.uuid()]);
const LogCursor = z.tuple([z.string(), z.string()]);
const TimeLogCursor = z.tuple([z.string(), z.uuid()]);

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) throw invalidRequest();
  return res.data;
}

export function toTaskStatus(r: Selectable<TaskStatuses>): TaskStatus {
  return TaskStatus.parse({
    id: r.id,
    spaceId: r.space_id,
    name: r.name,
    category: r.category,
    color: r.color,
    position: r.position,
    isDefault: r.is_default,
    createdAt: isoRequired(r.created_at),
  });
}

function toTaskTimeLog(r: Selectable<TaskTimeLogs>): TaskTimeLog {
  return TaskTimeLog.parse({
    id: r.id,
    spaceId: r.space_id,
    entityId: r.entity_id,
    instanceId: r.instance_id,
    eventEntityId: r.event_entity_id,
    userId: r.user_id,
    startedAt: isoRequired(r.started_at),
    endedAt: isoRequired(r.ended_at),
    durationSeconds: r.duration_seconds,
    note: r.note,
    createdAt: isoRequired(r.created_at),
  });
}

async function hydrateInstances(
  trx: Transaction<DB>,
  rows: Selectable<TaskInstances>[],
): Promise<TaskInstance[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const statusIds = [...new Set(rows.map((r) => r.status_id))];

  const [assigneeRows, statusRows] = await Promise.all([
    trx
      .selectFrom('task_instance_assignees')
      .select(['instance_id', 'user_id'])
      .where('instance_id', 'in', ids)
      .orderBy('assigned_at', 'asc')
      .execute(),
    trx.selectFrom('task_statuses').selectAll().where('id', 'in', statusIds).execute(),
  ]);

  const byInstance = new Map<string, string[]>();
  for (const a of assigneeRows) {
    const list = byInstance.get(a.instance_id) ?? [];
    list.push(a.user_id);
    byInstance.set(a.instance_id, list);
  }
  const statusMap = new Map(statusRows.map((s) => [s.id, toTaskStatus(s)]));

  return rows.map((r) =>
    TaskInstance.parse({
      id: r.id,
      spaceId: r.space_id,
      entityId: r.entity_id,
      statusId: r.status_id,
      status: statusMap.get(r.status_id),
      occurrenceIndex: r.occurrence_index,
      dueDate: r.due_date,
      completedAt: iso(r.completed_at),
      completedBy: r.completed_by,
      assignees: byInstance.get(r.id) ?? [],
      version: r.version,
      createdAt: isoRequired(r.created_at),
      updatedAt: isoRequired(r.updated_at),
    }),
  );
}

async function hydrateSingleInstance(
  trx: Transaction<DB>,
  row: Selectable<TaskInstances>,
): Promise<TaskInstance> {
  const [hydrated] = await hydrateInstances(trx, [row]);
  return hydrated!;
}

export function registerTaskRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
  // ── Task Statuses ──────────────────────────────────────────────────────────

  app.get('/api/spaces/:spaceId/task-statuses', async (request) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      const rows = await trx
        .selectFrom('task_statuses')
        .selectAll()
        .where('space_id', '=', spaceId)
        .orderBy('position', 'asc')
        .orderBy('id', 'asc')
        .execute();
      return TaskStatusesResponse.parse({ statuses: rows.map(toTaskStatus) });
    });
  });

  app.post('/api/spaces/:spaceId/task-statuses', async (request, reply) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const body = parseOrThrow(CreateTaskStatusBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    const status = await withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      let position = body.position;
      if (position === undefined) {
        const last = await trx
          .selectFrom('task_statuses')
          .select('position')
          .where('space_id', '=', spaceId)
          .orderBy('position', 'desc')
          .limit(1)
          .executeTakeFirst();
        position = positionAfter(last?.position ?? null);
      }

      if (body.isDefault) {
        await trx
          .updateTable('task_statuses')
          .set({ is_default: false })
          .where('space_id', '=', spaceId)
          .where('is_default', '=', true)
          .execute();
      }

      const row = await trx
        .insertInto('task_statuses')
        .values({
          space_id: spaceId,
          name: body.name,
          category: body.category,
          color: body.color ?? '#94a3b8',
          position,
          is_default: body.isDefault ?? false,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toTaskStatus(row);
    });

    return reply.code(201).send(status);
  });

  app.patch('/api/task-statuses/:id', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const body = parseOrThrow(PatchTaskStatusBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await trx
        .selectFrom('task_statuses')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst();
      if (!cur) throw notFound();

      if (body.isDefault === true && !cur.is_default) {
        await trx
          .updateTable('task_statuses')
          .set({ is_default: false })
          .where('space_id', '=', cur.space_id)
          .where('is_default', '=', true)
          .execute();
      }

      const set: Record<string, unknown> = {};
      if (body.name !== undefined) set.name = body.name;
      if (body.category !== undefined) set.category = body.category;
      if (body.color !== undefined) set.color = body.color;
      if (body.position !== undefined) set.position = body.position;
      if (body.isDefault !== undefined) set.is_default = body.isDefault;

      if (Object.keys(set).length === 0) return toTaskStatus(cur);

      const updated = await trx
        .updateTable('task_statuses')
        .set(set as never)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toTaskStatus(updated);
    });
  });

  app.delete('/api/task-statuses/:id', async (request, reply) => {
    const { id } = parseOrThrow(IdParams, request.params);
    await withUserTx(db, request.user!.id, async (trx) => {
      const deleted = await trx
        .deleteFrom('task_statuses')
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) throw notFound();
    });
    return reply.code(204).send();
  });

  // ── Task Instances ─────────────────────────────────────────────────────────

  app.get('/api/spaces/:spaceId/task-instances', async (request) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const query = parseOrThrow(TaskInstancesQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, InstanceCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      let q = trx
        .selectFrom('task_instances as ti')
        .innerJoin('task_statuses as ts', 'ts.id', 'ti.status_id')
        .innerJoin('registry as r', 'r.id', 'ti.entity_id')
        .selectAll('ti')
        .where('ti.space_id', '=', spaceId)
        .where('r.deleted_at', 'is', null)
        .where('r.archived_at', 'is', null);

      if (query.entityId) q = q.where('ti.entity_id', '=', query.entityId);
      if (query.statusId) q = q.where('ti.status_id', '=', query.statusId);
      if (query.category) q = q.where('ts.category', '=', query.category);
      if (!query.includeDone && !query.statusId && !query.category) {
        q = q.where('ts.category', 'in', ['open', 'in_progress']);
      }
      if (query.dueBefore) q = q.where('ti.due_date', '<=', query.dueBefore);
      if (query.dueAfter) q = q.where('ti.due_date', '>=', query.dueAfter);

      if (query.assigneeId === 'unassigned') {
        q = q.where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('task_instance_assignees as tia')
                .select(sql`1`.as('one'))
                .whereRef('tia.instance_id', '=', 'ti.id'),
            ),
          ),
        );
      } else if (query.assigneeId !== undefined) {
        const uid = query.assigneeId === 'me' ? request.user!.id : query.assigneeId;
        q = q.where(({ exists, selectFrom }) =>
          exists(
            selectFrom('task_instance_assignees as tia')
              .select(sql`1`.as('one'))
              .whereRef('tia.instance_id', '=', 'ti.id')
              .where('tia.user_id', '=', uid),
          ),
        );
      }

      if (cursor) {
        const [createdAt, id] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('ti.created_at', '<', new Date(createdAt)),
            eb.and([eb('ti.created_at', '=', new Date(createdAt)), eb('ti.id', '<', id)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('ti.created_at', 'desc')
        .orderBy('ti.id', 'desc')
        .limit(query.limit + 1)
        .execute();

      const slice = rows.slice(0, query.limit);
      const hydrated = await hydrateInstances(trx, slice);
      const last = slice.at(-1);
      const nextCursor =
        rows.length > query.limit && last
          ? Buffer.from(JSON.stringify([isoRequired(last.created_at), last.id]), 'utf8').toString(
              'base64url',
            )
          : null;

      return TaskInstancesResponse.parse({ items: hydrated, nextCursor });
    });
  });

  app.get('/api/entities/:id/instances', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const query = parseOrThrow(ListQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, InstanceCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      const entity = await trx
        .selectFrom('registry')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!entity) throw notFound();

      let q = trx.selectFrom('task_instances').selectAll().where('entity_id', '=', id);
      if (cursor) {
        const [createdAt, rowId] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('created_at', '<', new Date(createdAt)),
            eb.and([eb('created_at', '=', new Date(createdAt)), eb('id', '<', rowId)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('occurrence_index', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      const slice = rows.slice(0, query.limit);
      const hydrated = await hydrateInstances(trx, slice);
      const last = slice.at(-1);
      const nextCursor =
        rows.length > query.limit && last
          ? Buffer.from(JSON.stringify([isoRequired(last.created_at), last.id]), 'utf8').toString(
              'base64url',
            )
          : null;

      return TaskInstancesResponse.parse({ items: hydrated, nextCursor });
    });
  });

  app.patch('/api/task-instances/:instanceId', async (request) => {
    const { instanceId } = parseOrThrow(InstanceIdParams, request.params);
    const body = parseOrThrow(PatchTaskInstanceBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await trx
        .selectFrom('task_instances')
        .selectAll()
        .where('id', '=', instanceId)
        .forUpdate()
        .executeTakeFirst();
      if (!cur) throw notFound();

      if (body.baseVersion > cur.version) throw invalidRequest();
      if (body.baseVersion < cur.version) {
        throw editConflict(await hydrateSingleInstance(trx, cur), ['version']);
      }

      const set: Record<string, unknown> = {};
      if (body.statusId !== undefined) set.status_id = body.statusId;
      if (body.dueDate !== undefined) set.due_date = body.dueDate;

      let updated = cur;
      if (Object.keys(set).length > 0) {
        updated = await trx
          .updateTable('task_instances')
          .set(set as never)
          .where('id', '=', instanceId)
          .returningAll()
          .executeTakeFirstOrThrow();
      }

      if (body.assignees !== undefined) {
        await trx
          .deleteFrom('task_instance_assignees')
          .where('instance_id', '=', instanceId)
          .execute();
        if (body.assignees.length > 0) {
          await trx
            .insertInto('task_instance_assignees')
            .values(
              body.assignees.map((uid) => ({
                space_id: cur.space_id,
                instance_id: instanceId,
                user_id: uid,
              })),
            )
            .onConflict((oc) => oc.doNothing())
            .execute();
        }
      }

      return hydrateSingleInstance(trx, updated);
    });
  });

  app.post('/api/task-instances/:instanceId/complete', async (request) => {
    const { instanceId } = parseOrThrow(InstanceIdParams, request.params);
    const body = parseOrThrow(CompleteTaskInstanceBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await trx
        .selectFrom('task_instances')
        .selectAll()
        .where('id', '=', instanceId)
        .forUpdate()
        .executeTakeFirst();
      if (!cur) throw notFound();

      if (body.baseVersion > cur.version) throw invalidRequest();
      if (body.baseVersion < cur.version) {
        throw editConflict(await hydrateSingleInstance(trx, cur), ['version']);
      }

      let statusId = body.statusId;
      if (!statusId) {
        const doneStatus = await trx
          .selectFrom('task_statuses')
          .select('id')
          .where('space_id', '=', cur.space_id)
          .where('category', '=', 'done')
          .orderBy('position', 'asc')
          .limit(1)
          .executeTakeFirst();
        if (!doneStatus) throw invalidRequest();
        statusId = doneStatus.id;
      }

      const entity = await trx
        .selectFrom('registry')
        .select(['repeat_rule', 'repeat_start', 'repeat_mode'])
        .where('id', '=', cur.entity_id)
        .executeTakeFirstOrThrow();

      let nextDueDate: string | null = null;
      let spawnNext = false;
      if (entity.repeat_rule) {
        const todayIso = new Date(now()).toISOString().slice(0, 10);
        const parsed = parseRule(entity.repeat_rule);
        if (parsed.ok) {
          if (entity.repeat_mode === 'from_completion') {
            nextDueDate = nextFromCompletion(parsed.rule, todayIso);
          } else {
            const anchorStart = entity.repeat_start ?? cur.due_date ?? todayIso;
            const afterDate = cur.due_date ?? todayIso;
            nextDueDate = nextAfter(parsed.rule, anchorStart, afterDate);
          }
          spawnNext = nextDueDate !== null;
        }
      }

      await sql`
        select complete_task_instance(
          ${instanceId}::uuid,
          ${statusId}::uuid,
          ${nextDueDate}::date,
          ${spawnNext}::boolean
        )
      `.execute(trx);

      const updated = await trx
        .selectFrom('task_instances')
        .selectAll()
        .where('id', '=', instanceId)
        .executeTakeFirstOrThrow();
      return hydrateSingleInstance(trx, updated);
    });
  });

  app.post('/api/task-instances/:instanceId/undo', async (request) => {
    const { instanceId } = parseOrThrow(InstanceIdParams, request.params);
    const body = parseOrThrow(UndoTaskInstanceBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await trx
        .selectFrom('task_instances')
        .selectAll()
        .where('id', '=', instanceId)
        .forUpdate()
        .executeTakeFirst();
      if (!cur) throw notFound();

      if (body.baseVersion > cur.version) throw invalidRequest();
      if (body.baseVersion < cur.version) {
        throw editConflict(await hydrateSingleInstance(trx, cur), ['version']);
      }

      await sql`select undo_task_instance_completion(${instanceId}::uuid)`.execute(trx);

      const updated = await trx
        .selectFrom('task_instances')
        .selectAll()
        .where('id', '=', instanceId)
        .executeTakeFirstOrThrow();
      return hydrateSingleInstance(trx, updated);
    });
  });

  // ── Execution Logs ─────────────────────────────────────────────────────────

  app.get('/api/spaces/:spaceId/task-logs', async (request) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const query = parseOrThrow(TaskExecutionLogsQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, LogCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      let q = trx.selectFrom('task_execution_logs').selectAll().where('space_id', '=', spaceId);
      if (query.entityId) q = q.where('entity_id', '=', query.entityId);
      if (query.instanceId) q = q.where('instance_id', '=', query.instanceId);
      if (cursor) {
        const [changedAt, id] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('changed_at', '<', new Date(changedAt)),
            eb.and([eb('changed_at', '=', new Date(changedAt)), eb('id', '<', id)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('changed_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return TaskExecutionLogsResponse.parse(
        toPage(
          rows,
          query.limit,
          (r) =>
            TaskExecutionLog.parse({
              id: String(r.id),
              spaceId: r.space_id,
              entityId: r.entity_id,
              instanceId: r.instance_id,
              fromStatusId: r.from_status_id,
              toStatusId: r.to_status_id,
              changedBy: r.changed_by,
              changedAt: isoRequired(r.changed_at),
              note: r.note,
            }),
          (r) => [isoRequired(r.changed_at), String(r.id)],
        ),
      );
    });
  });

  app.get('/api/entities/:id/execution-logs', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const query = parseOrThrow(TaskExecutionLogsQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, LogCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      const entity = await trx
        .selectFrom('registry')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!entity) throw notFound();

      let q = trx.selectFrom('task_execution_logs').selectAll().where('entity_id', '=', id);
      if (query.instanceId) q = q.where('instance_id', '=', query.instanceId);
      if (cursor) {
        const [changedAt, rowId] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('changed_at', '<', new Date(changedAt)),
            eb.and([eb('changed_at', '=', new Date(changedAt)), eb('id', '<', rowId)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('changed_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return TaskExecutionLogsResponse.parse(
        toPage(
          rows,
          query.limit,
          (r) =>
            TaskExecutionLog.parse({
              id: String(r.id),
              spaceId: r.space_id,
              entityId: r.entity_id,
              instanceId: r.instance_id,
              fromStatusId: r.from_status_id,
              toStatusId: r.to_status_id,
              changedBy: r.changed_by,
              changedAt: isoRequired(r.changed_at),
              note: r.note,
            }),
          (r) => [isoRequired(r.changed_at), String(r.id)],
        ),
      );
    });
  });

  // ── Time Logs ──────────────────────────────────────────────────────────────

  app.get('/api/entities/:id/time-logs', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const query = parseOrThrow(TaskTimeLogsQuery, request.query);
    const cursor = query.cursor ? decodeCursor(query.cursor, TimeLogCursor) : null;

    return withUserTx(db, request.user!.id, async (trx) => {
      const entity = await trx
        .selectFrom('registry')
        .select('id')
        .where('id', '=', id)
        .executeTakeFirst();
      if (!entity) throw notFound();

      let q = trx.selectFrom('task_time_logs').selectAll().where('entity_id', '=', id);
      if (query.instanceId) q = q.where('instance_id', '=', query.instanceId);
      if (query.userId) q = q.where('user_id', '=', query.userId);
      if (cursor) {
        const [startedAt, rowId] = cursor;
        q = q.where((eb) =>
          eb.or([
            eb('started_at', '<', new Date(startedAt)),
            eb.and([eb('started_at', '=', new Date(startedAt)), eb('id', '<', rowId)]),
          ]),
        );
      }

      const rows = await q
        .orderBy('started_at', 'desc')
        .orderBy('id', 'desc')
        .limit(query.limit + 1)
        .execute();

      return TaskTimeLogsResponse.parse(
        toPage(rows, query.limit, toTaskTimeLog, (r) => [isoRequired(r.started_at), r.id]),
      );
    });
  });

  app.post('/api/entities/:id/time-logs', async (request, reply) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const body = parseOrThrow(CreateTaskTimeLogBody, request.body);

    const log = await withUserTx(db, request.user!.id, async (trx) => {
      const entity = await trx
        .selectFrom('registry')
        .select(['id', 'space_id'])
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!entity) throw notFound();

      const row = await trx
        .insertInto('task_time_logs')
        .values({
          space_id: entity.space_id,
          entity_id: entity.id,
          instance_id: body.instanceId ?? null,
          event_entity_id: body.eventEntityId ?? null,
          user_id: request.user!.id,
          started_at: new Date(body.startedAt),
          ended_at: new Date(body.endedAt),
          note: body.note ?? null,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toTaskTimeLog(row);
    });

    return reply.code(201).send(log);
  });

  app.patch('/api/time-logs/:logId', async (request) => {
    const { logId } = parseOrThrow(LogIdParams, request.params);
    const body = parseOrThrow(PatchTaskTimeLogBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await trx
        .selectFrom('task_time_logs')
        .selectAll()
        .where('id', '=', logId)
        .forUpdate()
        .executeTakeFirst();
      if (!cur) throw notFound();

      const nextStarted = body.startedAt ? new Date(body.startedAt) : new Date(cur.started_at);
      const nextEnded = body.endedAt ? new Date(body.endedAt) : new Date(cur.ended_at);
      if (nextEnded.getTime() < nextStarted.getTime()) throw invalidRequest();

      const set: Record<string, unknown> = {};
      if (body.instanceId !== undefined) set.instance_id = body.instanceId;
      if (body.eventEntityId !== undefined) set.event_entity_id = body.eventEntityId;
      if (body.startedAt !== undefined) set.started_at = nextStarted;
      if (body.endedAt !== undefined) set.ended_at = nextEnded;
      if (body.note !== undefined) set.note = body.note;

      if (Object.keys(set).length === 0) return toTaskTimeLog(cur);

      const updated = await trx
        .updateTable('task_time_logs')
        .set(set as never)
        .where('id', '=', logId)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toTaskTimeLog(updated);
    });
  });

  app.delete('/api/time-logs/:logId', async (request, reply) => {
    const { logId } = parseOrThrow(LogIdParams, request.params);
    await withUserTx(db, request.user!.id, async (trx) => {
      const deleted = await trx
        .deleteFrom('task_time_logs')
        .where('id', '=', logId)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) throw notFound();
    });
    return reply.code(204).send();
  });
}
