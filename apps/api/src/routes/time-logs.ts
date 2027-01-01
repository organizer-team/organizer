import type { DB } from '@organizer/db';
import {
  CreateTaskTimeLogBody,
  EventTimeLogParams,
  EventTimeLogResponse,
  LinkEventTimeLogBody,
  TaskTimeLog,
  TaskTimeLogParams,
  TaskTimeLogsResponse,
  TimeLogParams,
  UpdateTaskTimeLogBody,
} from '@organizer/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Kysely } from 'kysely';
import { parse } from '../content/store.js';
import { withUserTx } from '../db/with-user-tx.js';
import { ApiError, archived, crossSpace, invalidRequest, notFound } from '../errors.js';
import { currentUser } from './me.js';

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isEventAlreadyLoggedError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const pgErr = err as { code?: unknown; constraint?: unknown };
  return pgErr.code === '23505' && pgErr.constraint === 'task_time_logs_event_unique_idx';
}

function sendEventAlreadyLogged(reply: FastifyReply) {
  return reply.status(409).send({
    error: {
      code: 'event_already_logged',
      message: 'Calendar event is already logged to a task',
    },
  });
}

interface RawTimeLogRow {
  id: string;
  space_id: string;
  task_id: string;
  started_at: Date | string;
  ended_at: Date | string;
  duration_seconds: number;
  event_id: string | null;
  event_title: string | null;
  completion_id: string | null;
  task_title?: string | null;
  note: string;
  created_by: string | null;
  created_at: Date | string;
  updated_by: string | null;
  updated_at: Date | string;
}

function toTaskTimeLog(row: RawTimeLogRow): TaskTimeLog {
  const base = {
    id: row.id,
    spaceId: row.space_id,
    taskId: row.task_id,
    startedAt: toIso(row.started_at),
    endedAt: toIso(row.ended_at),
    durationSeconds: row.duration_seconds,
    eventId: row.event_id,
    eventTitle: row.event_title,
    completionId: row.completion_id,
    note: row.note,
    createdBy: row.created_by,
    createdAt: toIso(row.created_at),
    updatedBy: row.updated_by,
    updatedAt: toIso(row.updated_at),
  };
  if (row.task_title !== undefined) {
    return TaskTimeLog.parse({ ...base, taskTitle: row.task_title });
  }
  return TaskTimeLog.parse(base);
}

export function registerTimeLogRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  app.get('/api/tasks/:taskId/time-logs', async (request) => {
    const me = currentUser(request);
    const { taskId } = parse(TaskTimeLogParams, request.params);

    const result = await withUserTx(db, me.id, async (trx) => {
      const task = await trx
        .selectFrom('tasks')
        .select(['id', 'space_id'])
        .where('id', '=', taskId)
        .executeTakeFirst();
      if (!task) throw notFound();

      const rows = await trx
        .selectFrom('task_time_logs')
        .leftJoin('entities as event_entity', 'event_entity.id', 'task_time_logs.event_id')
        .select([
          'task_time_logs.id',
          'task_time_logs.space_id',
          'task_time_logs.task_id',
          'task_time_logs.started_at',
          'task_time_logs.ended_at',
          'task_time_logs.duration_seconds',
          'task_time_logs.event_id',
          'event_entity.title as event_title',
          'task_time_logs.completion_id',
          'task_time_logs.note',
          'task_time_logs.created_by',
          'task_time_logs.created_at',
          'task_time_logs.updated_by',
          'task_time_logs.updated_at',
        ])
        .where('task_time_logs.task_id', '=', taskId)
        .orderBy('task_time_logs.started_at', 'desc')
        .orderBy('task_time_logs.id', 'desc')
        .execute();

      const logs = rows.map(toTaskTimeLog);
      const totalDurationSeconds = logs.reduce((acc, log) => acc + log.durationSeconds, 0);
      return { logs, totalDurationSeconds };
    });

    return TaskTimeLogsResponse.parse(result);
  });

  app.post('/api/tasks/:taskId/time-logs', async (request, reply) => {
    const me = currentUser(request);
    const { taskId } = parse(TaskTimeLogParams, request.params);
    const body = parse(CreateTaskTimeLogBody, request.body);

    const durationSeconds =
      body.durationSeconds ??
      Math.max(1, Math.round((Date.parse(body.endedAt) - Date.parse(body.startedAt)) / 1000));

    try {
      const created = await withUserTx(db, me.id, async (trx) => {
        const task = await trx
          .selectFrom('tasks')
          .select(['id', 'space_id', 'deleted_at', 'archived_at'])
          .where('id', '=', taskId)
          .executeTakeFirst();
        if (!task || task.deleted_at !== null) throw notFound();
        if (task.archived_at !== null) throw archived();

        const completionId = body.completionId ?? null;
        if (completionId !== null) {
          const completion = await trx
            .selectFrom('task_completions')
            .select('id')
            .where('id', '=', completionId)
            .where('task_id', '=', task.id)
            .executeTakeFirst();
          if (!completion) throw new ApiError(422, 'invalid_request');
        }

        const inserted = await trx
          .insertInto('task_time_logs')
          .values({
            space_id: task.space_id,
            task_id: task.id,
            started_at: new Date(body.startedAt),
            ended_at: new Date(body.endedAt),
            duration_seconds: durationSeconds,
            event_id: body.eventId ?? null,
            completion_id: completionId,
            note: body.note ?? '',
          })
          .returning([
            'id',
            'space_id',
            'task_id',
            'started_at',
            'ended_at',
            'duration_seconds',
            'event_id',
            'completion_id',
            'note',
            'created_by',
            'created_at',
            'updated_by',
            'updated_at',
          ])
          .executeTakeFirstOrThrow();

        let eventTitle: string | null = null;
        if (inserted.event_id) {
          const ev = await trx
            .selectFrom('entities')
            .select('title')
            .where('id', '=', inserted.event_id)
            .executeTakeFirst();
          eventTitle = ev?.title ?? null;
        }

        return toTaskTimeLog({ ...inserted, event_title: eventTitle });
      });

      return reply.status(201).send(TaskTimeLog.parse(created));
    } catch (err) {
      if (isEventAlreadyLoggedError(err)) {
        return sendEventAlreadyLogged(reply);
      }
      throw err;
    }
  });

  app.patch('/api/time-logs/:logId', async (request, reply) => {
    const me = currentUser(request);
    const { logId } = parse(TimeLogParams, request.params);
    const body = parse(UpdateTaskTimeLogBody, request.body);

    try {
      const updated = await withUserTx(db, me.id, async (trx) => {
        const existing = await trx
          .selectFrom('task_time_logs')
          .select([
            'id',
            'space_id',
            'task_id',
            'started_at',
            'ended_at',
            'duration_seconds',
            'event_id',
            'completion_id',
            'note',
          ])
          .where('id', '=', logId)
          .executeTakeFirst();
        if (!existing) throw notFound();

        const startedAt = body.startedAt ?? toIso(existing.started_at);
        const endedAt = body.endedAt ?? toIso(existing.ended_at);
        if (Date.parse(endedAt) <= Date.parse(startedAt)) {
          throw invalidRequest();
        }

        const durationSeconds =
          body.durationSeconds ??
          (body.startedAt !== undefined || body.endedAt !== undefined
            ? Math.max(1, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000))
            : existing.duration_seconds);
        if (durationSeconds <= 0) {
          throw invalidRequest();
        }

        const eventId = body.eventId !== undefined ? body.eventId : existing.event_id;
        const completionId =
          body.completionId !== undefined ? body.completionId : existing.completion_id;
        if (completionId !== null && body.completionId !== undefined) {
          const completion = await trx
            .selectFrom('task_completions')
            .select('id')
            .where('id', '=', completionId)
            .where('task_id', '=', existing.task_id)
            .executeTakeFirst();
          if (!completion) throw new ApiError(422, 'invalid_request');
        }
        const note = body.note !== undefined ? body.note : existing.note;

        const row = await trx
          .updateTable('task_time_logs')
          .set({
            started_at: new Date(startedAt),
            ended_at: new Date(endedAt),
            duration_seconds: durationSeconds,
            event_id: eventId,
            completion_id: completionId,
            note,
          })
          .where('id', '=', logId)
          .returning([
            'id',
            'space_id',
            'task_id',
            'started_at',
            'ended_at',
            'duration_seconds',
            'event_id',
            'completion_id',
            'note',
            'created_by',
            'created_at',
            'updated_by',
            'updated_at',
          ])
          .executeTakeFirst();
        if (!row) throw notFound();

        let eventTitle: string | null = null;
        if (row.event_id) {
          const ev = await trx
            .selectFrom('entities')
            .select('title')
            .where('id', '=', row.event_id)
            .executeTakeFirst();
          eventTitle = ev?.title ?? null;
        }

        return toTaskTimeLog({ ...row, event_title: eventTitle });
      });

      return TaskTimeLog.parse(updated);
    } catch (err) {
      if (isEventAlreadyLoggedError(err)) {
        return sendEventAlreadyLogged(reply);
      }
      throw err;
    }
  });

  app.delete('/api/time-logs/:logId', async (request, reply) => {
    const me = currentUser(request);
    const { logId } = parse(TimeLogParams, request.params);

    await withUserTx(db, me.id, async (trx) => {
      const deleted = await trx
        .deleteFrom('task_time_logs')
        .where('id', '=', logId)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) throw notFound();
    });

    return reply.status(204).send();
  });

  app.get('/api/events/:eventId/time-log', async (request) => {
    const me = currentUser(request);
    const { eventId } = parse(EventTimeLogParams, request.params);

    const log = await withUserTx(db, me.id, async (trx) => {
      const event = await trx
        .selectFrom('events')
        .select(['id', 'space_id'])
        .where('id', '=', eventId)
        .executeTakeFirst();
      if (!event) throw notFound();

      const row = await trx
        .selectFrom('task_time_logs')
        .leftJoin('entities as event_entity', 'event_entity.id', 'task_time_logs.event_id')
        .leftJoin('entities as task_entity', 'task_entity.id', 'task_time_logs.task_id')
        .select([
          'task_time_logs.id',
          'task_time_logs.space_id',
          'task_time_logs.task_id',
          'task_time_logs.started_at',
          'task_time_logs.ended_at',
          'task_time_logs.duration_seconds',
          'task_time_logs.event_id',
          'event_entity.title as event_title',
          'task_time_logs.completion_id',
          'task_entity.title as task_title',
          'task_time_logs.note',
          'task_time_logs.created_by',
          'task_time_logs.created_at',
          'task_time_logs.updated_by',
          'task_time_logs.updated_at',
        ])
        .where('task_time_logs.event_id', '=', eventId)
        .executeTakeFirst();

      return row ? toTaskTimeLog(row) : null;
    });

    return EventTimeLogResponse.parse({ log });
  });

  app.post('/api/events/:eventId/time-log', async (request, reply) => {
    const me = currentUser(request);
    const { eventId } = parse(EventTimeLogParams, request.params);
    const body = parse(LinkEventTimeLogBody, request.body);

    try {
      const created = await withUserTx(db, me.id, async (trx) => {
        const event = await trx
          .selectFrom('events')
          .select(['id', 'space_id', 'start_at', 'end_at', 'deleted_at', 'archived_at'])
          .where('id', '=', eventId)
          .executeTakeFirst();
        if (!event || event.deleted_at !== null) throw notFound();
        if (event.archived_at !== null) throw archived();

        const task = await trx
          .selectFrom('tasks')
          .select(['id', 'space_id', 'deleted_at', 'archived_at'])
          .where('id', '=', body.taskId)
          .executeTakeFirst();
        if (!task || task.deleted_at !== null) throw notFound();
        if (task.archived_at !== null) throw archived();
        if (task.space_id !== event.space_id) throw crossSpace();

        const startedAt = toIso(event.start_at);
        const endedAt = toIso(event.end_at);
        const durationSeconds = Math.max(
          1,
          Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000),
        );

        const inserted = await trx
          .insertInto('task_time_logs')
          .values({
            space_id: event.space_id,
            task_id: task.id,
            started_at: new Date(startedAt),
            ended_at: new Date(endedAt),
            duration_seconds: durationSeconds,
            event_id: event.id,
            note: body.note ?? '',
          })
          .returning([
            'id',
            'space_id',
            'task_id',
            'started_at',
            'ended_at',
            'duration_seconds',
            'event_id',
            'completion_id',
            'note',
            'created_by',
            'created_at',
            'updated_by',
            'updated_at',
          ])
          .executeTakeFirstOrThrow();

        const entities = await trx
          .selectFrom('entities')
          .select(['id', 'title'])
          .where('id', 'in', [event.id, task.id])
          .execute();
        const titleById = new Map(entities.map((e) => [e.id, e.title]));

        return toTaskTimeLog({
          ...inserted,
          event_title: titleById.get(event.id) ?? null,
          task_title: titleById.get(task.id) ?? null,
        });
      });

      return reply.status(201).send(TaskTimeLog.parse(created));
    } catch (err) {
      if (isEventAlreadyLoggedError(err)) {
        return sendEventAlreadyLogged(reply);
      }
      throw err;
    }
  });

  app.delete('/api/events/:eventId/time-log', async (request, reply) => {
    const me = currentUser(request);
    const { eventId } = parse(EventTimeLogParams, request.params);

    await withUserTx(db, me.id, async (trx) => {
      const deleted = await trx
        .deleteFrom('task_time_logs')
        .where('event_id', '=', eventId)
        .returning('id')
        .executeTakeFirst();
      if (!deleted) throw notFound();
    });

    return reply.status(204).send();
  });
}
