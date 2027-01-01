import type { DB } from '@organizer/db';
import {
  CloseTaskPeriodBody,
  CompleteTaskBody,
  CreateTaskLogTimeBody,
  EntityParams,
  LogEventTimeBody,
  StopTaskTimerBody,
  TaskActionLogResponse,
  TaskLogEntry,
  TaskLogEntryResponse,
  TaskLogListQuery,
  TaskLogListResponse,
  UndoTaskLogBody,
  UpdateTaskLogBody,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import { decodeCursor, toPage } from '../content/cursor.js';
import { nextDue, serverToday } from '../content/routines.js';
import { getLive, parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import {
  ApiError,
  archived,
  editConflict,
  forbidden,
  invalidRequest,
  notFound,
} from '../errors.js';
import { toTask } from './content.js';
import { currentUser } from './me.js';

function pgError(err: unknown): { code?: string; constraint?: string } | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as { code?: unknown; constraint?: unknown };
  if (typeof e.code !== 'string') return null;
  return { code: e.code, constraint: typeof e.constraint === 'string' ? e.constraint : undefined };
}

interface TaskLogRow {
  id: string;
  space_id: string;
  task_id: string;
  kind: 'time' | 'status' | 'completion' | 'period_closed';
  user_id: string | null;
  occurred_at: Date;
  source: 'manual' | 'timer' | 'event' | null;
  started_at: Date | null;
  ended_at: Date | null;
  duration_seconds: number | null;
  event_id: string | null;
  completion_id: string | null;
  from_status: 'todo' | 'in_progress' | 'done' | null;
  to_status: 'todo' | 'in_progress' | 'done' | null;
  due_date: string | null;
  next_due_date: string | null;
  task_version: number | null;
  voided_at: Date | null;
  voided_by: string | null;
  note: string;
  created_at: Date;
  updated_at: Date;
  at_key?: string;
}

const LOG_COLUMNS = sql`id, space_id, task_id, kind, user_id, occurred_at, source, started_at,
  ended_at, duration_seconds, event_id, completion_id, from_status, to_status, due_date,
  next_due_date, task_version, voided_at, voided_by, note, created_at, updated_at,
  to_json(occurred_at) #>> '{}' as at_key`;

function toTaskLogEntry(r: TaskLogRow): TaskLogEntry {
  return {
    id: r.id,
    spaceId: r.space_id,
    taskId: r.task_id,
    kind: r.kind,
    userId: r.user_id,
    occurredAt: new Date(r.occurred_at).toISOString(),
    source: r.source,
    startedAt: r.started_at ? new Date(r.started_at).toISOString() : null,
    endedAt: r.ended_at ? new Date(r.ended_at).toISOString() : null,
    durationSeconds: r.duration_seconds === null ? null : Number(r.duration_seconds),
    eventId: r.event_id,
    completionId: r.completion_id,
    fromStatus: r.from_status,
    toStatus: r.to_status,
    dueDate: r.due_date,
    nextDueDate: r.next_due_date,
    taskVersion: r.task_version,
    voidedAt: r.voided_at ? new Date(r.voided_at).toISOString() : null,
    voidedBy: r.voided_by,
    note: r.note,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function getLogEntry(trx: Transaction<DB>, id: string): Promise<TaskLogRow> {
  const { rows } = await sql<TaskLogRow>`
    select ${LOG_COLUMNS} from task_log where id = ${id}::uuid`.execute(trx);
  if (!rows[0]) throw notFound();
  return rows[0];
}

function mapTaskLogPgError(err: unknown): never {
  const pg = pgError(err);
  if (pg) {
    if (pg.code === 'P0002') throw notFound();
    if (pg.code === '42501') throw forbidden();
    if (pg.code === '55000' && pg.constraint === 'archived') throw archived();
    if (pg.code === '23505') {
      if (pg.constraint === 'task_log_running_idx') {
        throw new ApiError(409, 'timer_already_running');
      }
      if (pg.constraint === 'task_log_event_idx') {
        throw new ApiError(409, 'event_already_logged');
      }
      throw new ApiError(409, 'conflict');
    }
    if (pg.code === '22023') {
      if (pg.constraint === 'invalid_completion') throw new ApiError(422, 'invalid_completion');
      if (pg.constraint === 'not_a_routine') throw new ApiError(422, 'not_a_routine');
      if (pg.constraint === 'base_version_ahead') throw new ApiError(422, 'invalid_request');
      if (pg.constraint === 'next_due_required') throw invalidRequest();
      throw invalidRequest();
    }
    if (pg.code === '23514' || pg.code === '22P02') throw invalidRequest();
  }
  throw err;
}

const LogCursor = z.tuple([z.iso.datetime({ offset: true }), z.uuid()]);

export function registerTaskLogRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  // GET /api/tasks/:id/log
  app.get('/api/tasks/:id/log', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const q = parse(TaskLogListQuery, request.query);
    const after = q.cursor === undefined ? undefined : decodeCursor(q.cursor, LogCursor);

    const result = await withUserTx(db, me.id, async (trx) => {
      await getLive(trx, 'task', id);
      const { rows } = await sql<TaskLogRow>`
        select ${LOG_COLUMNS} from task_log
         where task_id = ${id}::uuid
           ${q.kinds ? sql`and kind = any(${q.kinds}::task_log_kind[])` : sql``}
           ${after ? sql`and (occurred_at, id) < (${after[0]}::timestamptz, ${after[1]}::uuid)` : sql``}
         order by occurred_at desc, id desc
         limit ${q.limit + 1}`.execute(trx);

      const page = toPage(rows, q.limit, toTaskLogEntry, (r) => [r.at_key!, r.id]);

      const { rows: statsRows } = await sql<{
        completions: number;
        last_completed_at: Date | null;
        total_seconds: string | number;
        unlinked_seconds: string | number;
      }>`
        select completions, last_completed_at, total_seconds, unlinked_seconds
          from task_log_stats
         where task_id = ${id}::uuid`.execute(trx);

      const s = statsRows[0];
      return {
        entries: page.items,
        nextCursor: page.nextCursor,
        stats: {
          completions: s ? Number(s.completions) : 0,
          lastCompletedAt: s?.last_completed_at
            ? new Date(s.last_completed_at).toISOString()
            : null,
          totalSeconds: s ? Number(s.total_seconds) : 0,
          unlinkedSeconds: s ? Number(s.unlinked_seconds) : 0,
        },
      };
    });

    return TaskLogListResponse.parse(result);
  });

  // POST /api/tasks/:id/log/time
  app.post('/api/tasks/:id/log/time', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(CreateTaskLogTimeBody, request.body);

    const entry = await withUserTx(db, me.id, async (trx) => {
      const task = await getLive(trx, 'task', id);
      try {
        const { rows } = await sql<TaskLogRow>`
          insert into task_log (space_id, task_id, kind, user_id, occurred_at, source,
                                started_at, ended_at, completion_id, note)
          values (${task.space_id}::uuid, ${id}::uuid, 'time', ${me.id}::uuid,
                  ${body.startedAt}::timestamptz, 'manual',
                  ${body.startedAt}::timestamptz, ${body.endedAt}::timestamptz,
                  ${body.completionId ?? null}::uuid, ${body.note ?? ''})
          returning ${LOG_COLUMNS}`.execute(trx);
        return toTaskLogEntry(rows[0]!);
      } catch (err) {
        mapTaskLogPgError(err);
      }
    });

    return reply.status(201).send(TaskLogEntryResponse.parse({ entry }));
  });

  // POST /api/tasks/:id/timer/start
  app.post('/api/tasks/:id/timer/start', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);

    const entry = await withUserTx(db, me.id, async (trx) => {
      try {
        const { rows } = await sql<{ id: string }>`
          select start_task_timer(${id}::uuid) as id`.execute(trx);
        return toTaskLogEntry(await getLogEntry(trx, rows[0]!.id));
      } catch (err) {
        mapTaskLogPgError(err);
      }
    });

    return reply.status(201).send(TaskLogEntryResponse.parse({ entry }));
  });

  // POST /api/task-log/:id/stop
  app.post('/api/task-log/:id/stop', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(StopTaskTimerBody, request.body ?? {});

    const entry = await withUserTx(db, me.id, async (trx) => {
      try {
        await sql`select stop_task_timer(${id}::uuid, ${body.endedAt ?? null}::timestamptz)`.execute(
          trx,
        );
        return toTaskLogEntry(await getLogEntry(trx, id));
      } catch (err) {
        mapTaskLogPgError(err);
      }
    });

    return TaskLogEntryResponse.parse({ entry });
  });

  // POST /api/events/:id/log-time
  app.post('/api/events/:id/log-time', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(LogEventTimeBody, request.body);

    const entry = await withUserTx(db, me.id, async (trx) => {
      try {
        const { rows } = await sql<{ id: string }>`
          select log_event_time(${id}::uuid, ${body.taskId}::uuid) as id`.execute(trx);
        return toTaskLogEntry(await getLogEntry(trx, rows[0]!.id));
      } catch (err) {
        mapTaskLogPgError(err);
      }
    });

    return reply.status(201).send(TaskLogEntryResponse.parse({ entry }));
  });

  // PATCH /api/task-log/:id
  app.patch('/api/task-log/:id', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UpdateTaskLogBody, request.body);

    const entry = await withUserTx(db, me.id, async (trx) => {
      const existing = await getLogEntry(trx, id);
      if (existing.user_id !== me.id) throw forbidden();

      const updates: Record<string, unknown> = {};
      if (body.note !== undefined) updates.note = body.note;
      if (body.startedAt !== undefined) updates.started_at = body.startedAt;
      if (body.endedAt !== undefined) updates.ended_at = body.endedAt;
      if (body.completionId !== undefined) updates.completion_id = body.completionId;

      if (Object.keys(updates).length === 0) return toTaskLogEntry(existing);

      try {
        const updated = await trx
          .updateTable('task_log')
          .set(updates)
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirst();
        if (!updated) throw forbidden();
        return toTaskLogEntry(updated as unknown as TaskLogRow);
      } catch (err) {
        mapTaskLogPgError(err);
      }
    });

    return TaskLogEntryResponse.parse({ entry });
  });

  // DELETE /api/task-log/:id
  app.delete('/api/task-log/:id', async (request, reply) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);

    await withUserTx(db, me.id, async (trx) => {
      const existing = await getLogEntry(trx, id);
      if (existing.kind !== 'time' || existing.user_id !== me.id) throw forbidden();
      const deleted = await trx
        .deleteFrom('task_log')
        .where('id', '=', id)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) throw forbidden();
    });

    return reply.status(204).send();
  });

  // POST /api/tasks/:id/complete
  app.post('/api/tasks/:id/complete', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(CompleteTaskBody, request.body);

    const result = await withUserTx(db, me.id, async (trx) => {
      try {
        const { rows } = await sql<{ id: string }>`
          select complete_task(${id}::uuid, ${body.baseVersion}::int) as id`.execute(trx);
        const task = await getLive(trx, 'task', id);
        const entry = await getLogEntry(trx, rows[0]!.id);
        return { task: toTask(task), entry: toTaskLogEntry(entry) };
      } catch (err) {
        const pg = pgError(err);
        if (pg?.code === '22023' && pg.constraint === 'base_version_stale') {
          const current = await getLive(trx, 'task', id);
          throw editConflict(toTask(current), ['version']);
        }
        mapTaskLogPgError(err);
      }
    });

    return TaskActionLogResponse.parse(result);
  });

  // POST /api/tasks/:id/close-period
  app.post('/api/tasks/:id/close-period', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(CloseTaskPeriodBody, request.body);

    const result = await withUserTx(db, me.id, async (trx) => {
      const current = await getLive(trx, 'task', id);
      let pNextDue: string | null = null;
      let pEnded = false;

      if (body.ended === true) {
        pEnded = true;
        pNextDue = null;
      } else if (body.nextDue !== undefined) {
        pNextDue = body.nextDue;
        pEnded = false;
      } else if (current.repeat_rule !== null) {
        const { rows: countRows } = await sql<{ c: number }>`
          select count(*)::int as c from task_log
           where task_id = ${id}::uuid and kind = 'period_closed' and voided_at is null`.execute(
          trx,
        );
        const computed = nextDue(current, countRows[0]?.c ?? 0, serverToday(), undefined);
        pNextDue = computed.next;
        pEnded = computed.ended;
      }

      try {
        const { rows } = await sql<{ id: string }>`
          select close_task_period(${id}::uuid, ${body.baseVersion}::int,
                                   ${pNextDue}::date, ${pEnded}) as id`.execute(trx);
        const task = await getLive(trx, 'task', id);
        const entry = await getLogEntry(trx, rows[0]!.id);
        return { task: toTask(task), entry: toTaskLogEntry(entry) };
      } catch (err) {
        const pg = pgError(err);
        if (pg?.code === '22023' && pg.constraint === 'base_version_stale') {
          const latest = await getLive(trx, 'task', id);
          throw editConflict(toTask(latest), ['version']);
        }
        mapTaskLogPgError(err);
      }
    });

    return TaskActionLogResponse.parse(result);
  });

  // POST /api/task-log/:id/undo
  app.post('/api/task-log/:id/undo', async (request) => {
    const me = currentUser(request);
    const { id } = parse(EntityParams, request.params);
    const body = parse(UndoTaskLogBody, request.body ?? {});

    const result = await withUserTx(db, me.id, async (trx) => {
      const existing = await getLogEntry(trx, id);
      if (existing.voided_at !== null) throw notFound();

      try {
        if (existing.kind === 'period_closed') {
          if (body.baseVersion === undefined) throw invalidRequest();
          await sql`select undo_task_period_close(${id}::uuid, ${body.baseVersion}::int)`.execute(
            trx,
          );
        } else if (existing.kind === 'completion') {
          await sql`select undo_task_completion(${id}::uuid)`.execute(trx);
        } else {
          throw new ApiError(422, 'invalid_request');
        }
        const task = await getLive(trx, 'task', existing.task_id);
        const entry = await getLogEntry(trx, id);
        return { task: toTask(task), entry: toTaskLogEntry(entry) };
      } catch (err) {
        const pg = pgError(err);
        if (pg?.code === '22023' && pg.constraint === 'base_version_stale') {
          const latest = await getLive(trx, 'task', existing.task_id);
          throw editConflict(toTask(latest), ['version']);
        }
        mapTaskLogPgError(err);
      }
    });

    return TaskActionLogResponse.parse(result);
  });
}
