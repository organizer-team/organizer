import type { Calendars, DB, Registry } from '@organizer/db';
import {
  InvalidSeriesError,
  expandSeries,
  localToInstant,
  type Exceptions,
  type Series,
} from '@organizer/rules';
import {
  Calendar,
  CalendarQuery,
  CalendarResponse,
  CalendarTaskItem,
  CalendarUserSettings,
  CalendarsResponse,
  CreateCalendarBody,
  MAX_CALENDAR_DAYS,
  Occurrence,
  PatchCalendarBody,
  PatchCalendarSettingsBody,
  PatchOccurrenceBody,
  ProjectDeadline,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { archived, invalidPosition, invalidRequest, notFound, rangeTooLarge } from '../errors.js';
import { addDays, daysBetween } from '../content/agenda-days.js';
import { derivedColumns, localOf, seriesOf } from '../content/events.js';
import { isValidPosition, positionAfter } from '../content/position.js';
import {
  checkRegistryVersion,
  iso,
  isoRequired,
  lockRegistryRow,
  requireLiveSpace,
  toRegistryEntity,
} from '../content/registry.js';
import { toTaskStatus } from './tasks.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });
const IdParams = z.object({ id: z.uuid() });
const OccurrenceParams = z.object({
  id: z.uuid(),
  key: z.string().min(1).max(100),
});

const MAX_OCCURRENCES_PER_SERIES = 1000;
const MAX_OCCURRENCES_PER_REQUEST = 5000;

function parseOrThrow<T>(schema: z.ZodType<T>, input: unknown): T {
  const res = schema.safeParse(input);
  if (!res.success) throw invalidRequest();
  return res.data;
}

function toCalendar(
  r: Selectable<Calendars>,
  settings?: { is_visible: boolean; color_override: string | null } | null,
): Calendar {
  return Calendar.parse({
    id: r.id,
    spaceId: r.space_id,
    name: r.name,
    color: r.color,
    timezone: r.timezone,
    isDefault: r.is_default,
    position: r.position,
    createdAt: isoRequired(r.created_at),
    createdBy: r.created_by,
    updatedAt: isoRequired(r.updated_at),
    updatedBy: r.updated_by,
    deletedAt: iso(r.deleted_at),
    deletedBy: r.deleted_by,
    ...(settings ? { isVisible: settings.is_visible, colorOverride: settings.color_override } : {}),
  });
}

export function expandRegistryEvent(
  row: Selectable<Registry>,
  fromInstant: Date,
  toInstant: Date,
  fromDate: string,
  toDate: string,
): Occurrence[] {
  if (!row.calendar_id) return [];
  const exceptions =
    row.exceptions && typeof row.exceptions === 'object' && !Array.isArray(row.exceptions)
      ? (row.exceptions as Exceptions)
      : {};
  const series: Series = { ...seriesOf(row), exceptions };
  let expanded;
  try {
    expanded = expandSeries(
      series,
      { from: fromInstant, to: toInstant, fromDate, toDate },
      MAX_OCCURRENCES_PER_SERIES + 1,
    );
  } catch (err) {
    if (err instanceof InvalidSeriesError) return [];
    throw err;
  }
  if (expanded.length > MAX_OCCURRENCES_PER_SERIES) throw rangeTooLarge();

  return expanded.map((occ) =>
    Occurrence.parse({
      entityId: row.id,
      calendarId: row.calendar_id!,
      key: occ.key,
      title: occ.title ?? row.title,
      startsAt: occ.startsAt.toISOString(),
      endsAt: occ.endsAt.toISOString(),
      allDay: row.all_day,
      ...(occ.startDate ? { startDate: occ.startDate } : {}),
      ...(occ.endDate ? { endDate: occ.endDate } : {}),
      timezone: row.timezone ?? 'UTC',
      recurring: Boolean(row.rrule),
      modified: Boolean(occ.modified),
      location: row.location,
      paraRole: row.para_role,
    }),
  );
}

async function fetchCalendarSettings(
  trx: Transaction<DB>,
  userId: string,
  calendarIds: string[],
): Promise<Map<string, { is_visible: boolean; color_override: string | null }>> {
  if (calendarIds.length === 0) return new Map();
  const rows = await trx
    .selectFrom('calendar_user_settings')
    .select(['calendar_id', 'is_visible', 'color_override'])
    .where('user_id', '=', userId)
    .where('calendar_id', 'in', calendarIds)
    .execute();
  return new Map(rows.map((r) => [r.calendar_id, r]));
}

export function registerCalendarRoutes(app: FastifyInstance, db: Kysely<DB>): void {
  // GET /api/spaces/:spaceId/calendars
  app.get('/api/spaces/:spaceId/calendars', async (request) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      const rows = await trx
        .selectFrom('calendars')
        .selectAll()
        .where('space_id', '=', spaceId)
        .where('deleted_at', 'is', null)
        .orderBy('position', 'asc')
        .orderBy('id', 'asc')
        .execute();
      const settingsMap = await fetchCalendarSettings(
        trx,
        request.user!.id,
        rows.map((r) => r.id),
      );
      return CalendarsResponse.parse({
        calendars: rows.map((r) => toCalendar(r, settingsMap.get(r.id))),
      });
    });
  });

  // POST /api/spaces/:spaceId/calendars
  app.post('/api/spaces/:spaceId/calendars', async (request, reply) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const body = parseOrThrow(CreateCalendarBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    const cal = await withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);
      let position = body.position;
      if (position === undefined) {
        const last = await trx
          .selectFrom('calendars')
          .select('position')
          .where('space_id', '=', spaceId)
          .where('deleted_at', 'is', null)
          .orderBy('position', 'desc')
          .limit(1)
          .executeTakeFirst();
        position = positionAfter(last?.position ?? null);
      }

      if (body.isDefault) {
        await trx
          .updateTable('calendars')
          .set({ is_default: false })
          .where('space_id', '=', spaceId)
          .where('is_default', '=', true)
          .execute();
      }

      const row = await trx
        .insertInto('calendars')
        .values({
          space_id: spaceId,
          name: body.name,
          color: body.color ?? '#3b82f6',
          timezone: body.timezone ?? 'UTC',
          is_default: body.isDefault ?? false,
          position,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toCalendar(row);
    });

    return reply.code(201).send(cal);
  });

  // PATCH /api/calendars/:id
  app.patch('/api/calendars/:id', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const body = parseOrThrow(PatchCalendarBody, request.body);
    if (body.position !== undefined && !isValidPosition(body.position)) {
      throw invalidPosition();
    }

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await trx
        .selectFrom('calendars')
        .selectAll()
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (!cur) throw notFound();

      if (body.isDefault === true && !cur.is_default) {
        await trx
          .updateTable('calendars')
          .set({ is_default: false })
          .where('space_id', '=', cur.space_id)
          .where('is_default', '=', true)
          .execute();
      }

      const set: Record<string, unknown> = {};
      if (body.name !== undefined) set.name = body.name;
      if (body.color !== undefined) set.color = body.color;
      if (body.timezone !== undefined) set.timezone = body.timezone;
      if (body.isDefault !== undefined) set.is_default = body.isDefault;
      if (body.position !== undefined) set.position = body.position;

      if (Object.keys(set).length === 0) return toCalendar(cur);

      const updated = await trx
        .updateTable('calendars')
        .set(set as never)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toCalendar(updated);
    });
  });

  // DELETE /api/calendars/:id (soft delete)
  app.delete('/api/calendars/:id', async (request, reply) => {
    const { id } = parseOrThrow(IdParams, request.params);
    await withUserTx(db, request.user!.id, async (trx) => {
      const updated = await trx
        .updateTable('calendars')
        .set({ deleted_at: sql`now()` })
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (!updated) throw notFound();
    });
    return reply.code(204).send();
  });

  // PATCH /api/calendars/:id/settings
  app.patch('/api/calendars/:id/settings', async (request) => {
    const { id } = parseOrThrow(IdParams, request.params);
    const body = parseOrThrow(PatchCalendarSettingsBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cal = await trx
        .selectFrom('calendars')
        .select('id')
        .where('id', '=', id)
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!cal) throw notFound();

      const row = await trx
        .insertInto('calendar_user_settings')
        .values({
          calendar_id: id,
          user_id: request.user!.id,
          is_visible: body.isVisible ?? true,
          color_override: body.colorOverride ?? null,
        })
        .onConflict((oc) =>
          oc.columns(['calendar_id', 'user_id']).doUpdateSet({
            ...(body.isVisible !== undefined ? { is_visible: body.isVisible } : {}),
            ...(body.colorOverride !== undefined ? { color_override: body.colorOverride } : {}),
          }),
        )
        .returningAll()
        .executeTakeFirstOrThrow();

      return CalendarUserSettings.parse({
        calendarId: row.calendar_id,
        userId: row.user_id,
        isVisible: row.is_visible,
        colorOverride: row.color_override,
        updatedAt: isoRequired(row.updated_at),
      });
    });
  });

  // GET /api/spaces/:spaceId/calendar
  app.get('/api/spaces/:spaceId/calendar', async (request) => {
    const { spaceId } = parseOrThrow(SpaceIdParams, request.params);
    const query = parseOrThrow(CalendarQuery, request.query);
    if (daysBetween(query.from, query.to) > MAX_CALENDAR_DAYS) {
      throw rangeTooLarge();
    }

    const types = new Set(query.types ?? ['events', 'tasks', 'projects']);
    const fromInstant = localToInstant(`${query.from}T00:00`, query.tz);
    const toInstant = localToInstant(`${query.to}T00:00`, query.tz);

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      const events: Occurrence[] = [];
      if (types.has('events')) {
        let eq = trx
          .selectFrom('registry')
          .selectAll()
          .where('space_id', '=', spaceId)
          .where('deleted_at', 'is', null)
          .where('archived_at', 'is', null)
          .where('calendar_id', 'is not', null)
          .where('start_at', '<', toInstant)
          .where((eb) =>
            eb.or([
              eb('end_at', '>', fromInstant),
              eb('recurrence_end_at', 'is', null),
              eb('recurrence_end_at', '>=', fromInstant),
            ]),
          );
        if (query.calendarIds) {
          eq = eq.where('calendar_id', 'in', query.calendarIds);
        }
        const rows = await eq.execute();
        for (const row of rows) {
          const occs = expandRegistryEvent(row, fromInstant, toInstant, query.from, query.to);
          events.push(...occs);
          if (events.length > MAX_OCCURRENCES_PER_REQUEST) throw rangeTooLarge();
        }
        events.sort(
          (a, b) => a.startsAt.localeCompare(b.startsAt) || a.entityId.localeCompare(b.entityId),
        );
      }

      const tasks: CalendarTaskItem[] = [];
      if (types.has('tasks')) {
        const lastDate = addDays(query.to, -1);
        const rows = await trx
          .selectFrom('task_instances as ti')
          .innerJoin('registry as r', 'r.id', 'ti.entity_id')
          .innerJoin('task_statuses as ts', 'ts.id', 'ti.status_id')
          .select([
            'ti.id',
            'ti.space_id',
            'ti.entity_id',
            'ti.status_id',
            'ti.occurrence_index',
            'ti.due_date',
            'ti.completed_at',
            'ti.completed_by',
            'ti.version',
            'ti.created_at',
            'ti.updated_at',
            'r.title',
            'r.para_role',
            'ts.name as status_name',
            'ts.category as status_category',
            'ts.color as status_color',
            'ts.position as status_position',
            'ts.is_default as status_is_default',
            'ts.created_at as status_created_at',
          ])
          .where('ti.space_id', '=', spaceId)
          .where('r.deleted_at', 'is', null)
          .where('r.archived_at', 'is', null)
          .where('ti.due_date', '>=', query.from)
          .where('ti.due_date', '<=', lastDate)
          .orderBy('ti.due_date', 'asc')
          .orderBy('ti.id', 'asc')
          .execute();

        const instanceIds = rows.map((r) => r.id);
        const assigneeRows =
          instanceIds.length > 0
            ? await trx
                .selectFrom('task_instance_assignees')
                .select(['instance_id', 'user_id'])
                .where('instance_id', 'in', instanceIds)
                .execute()
            : [];
        const byInst = new Map<string, string[]>();
        for (const a of assigneeRows) {
          const list = byInst.get(a.instance_id) ?? [];
          list.push(a.user_id);
          byInst.set(a.instance_id, list);
        }

        for (const r of rows) {
          tasks.push(
            CalendarTaskItem.parse({
              id: r.id,
              spaceId: r.space_id,
              entityId: r.entity_id,
              statusId: r.status_id,
              status: toTaskStatus({
                id: r.status_id,
                space_id: r.space_id,
                name: r.status_name,
                category: r.status_category,
                color: r.status_color,
                position: r.status_position,
                is_default: r.status_is_default,
                created_at: r.status_created_at,
              }),
              occurrenceIndex: r.occurrence_index,
              dueDate: r.due_date,
              completedAt: iso(r.completed_at),
              completedBy: r.completed_by,
              assignees: byInst.get(r.id) ?? [],
              version: r.version,
              createdAt: isoRequired(r.created_at),
              updatedAt: isoRequired(r.updated_at),
              title: r.title,
              paraRole: r.para_role,
            }),
          );
        }
      }

      const projects: ProjectDeadline[] = [];
      if (types.has('projects')) {
        const lastDate = addDays(query.to, -1);
        const rows = await trx
          .selectFrom('registry')
          .select(['id', 'title', 'deadline', 'project_status'])
          .where('space_id', '=', spaceId)
          .where('deleted_at', 'is', null)
          .where('archived_at', 'is', null)
          .where('para_role', '=', 'project')
          .where('deadline', '>=', query.from)
          .where('deadline', '<=', lastDate)
          .orderBy('deadline', 'asc')
          .orderBy('id', 'asc')
          .execute();
        for (const r of rows) {
          if (r.deadline) {
            projects.push(
              ProjectDeadline.parse({
                id: r.id,
                title: r.title,
                deadline: r.deadline,
                projectStatus: r.project_status ?? 'active',
              }),
            );
          }
        }
      }

      return CalendarResponse.parse({ events, tasks, projects });
    });
  });

  // PATCH /api/entities/:id/occurrences/:key
  app.patch('/api/entities/:id/occurrences/:key', async (request) => {
    const { id, key } = parseOrThrow(OccurrenceParams, request.params);
    const body = parseOrThrow(PatchOccurrenceBody, request.body);

    return withUserTx(db, request.user!.id, async (trx) => {
      const cur = await lockRegistryRow(trx, id);
      if (cur.deleted_at !== null) throw notFound();
      if (cur.archived_at !== null) throw archived();
      if (!cur.calendar_id || !cur.rrule) throw invalidRequest();

      await checkRegistryVersion(trx, cur, body.baseVersion, ['event'], true);

      const curExceptions =
        cur.exceptions && typeof cur.exceptions === 'object' && !Array.isArray(cur.exceptions)
          ? { ...(cur.exceptions as Record<string, Record<string, unknown>>) }
          : {};

      if (body.scope === 'only_this') {
        if (body.cancelled) {
          curExceptions[key] = { cancelled: true };
        } else {
          const entry: Record<string, unknown> = { ...(curExceptions[key] ?? {}) };
          if (body.title !== undefined) entry.title = body.title;
          if (body.startLocal !== undefined) entry.start_local = body.startLocal;
          if (body.endLocal !== undefined) entry.end_local = body.endLocal;
          if (body.startDate !== undefined) entry.start_date = body.startDate;
          if (body.endDate !== undefined) entry.end_date = body.endDate;
          if (body.location !== undefined) entry.location = body.location;
          curExceptions[key] = entry;
        }
        const updated = await trx
          .updateTable('registry')
          .set({ exceptions: curExceptions as never })
          .where('id', '=', id)
          .returningAll()
          .executeTakeFirstOrThrow();
        return toRegistryEntity(updated);
      }

      // `all` or `this_and_following`: update the series fields directly (for `all`)
      const set: Record<string, unknown> = {};
      if (body.title !== undefined) set.title = body.title;
      if (body.location !== undefined) set.location = body.location;
      if (body.timezone !== undefined) set.timezone = body.timezone;
      if (body.startLocal !== undefined) set.start_local = body.startLocal;
      if (body.endLocal !== undefined) set.end_local = body.endLocal;
      if (body.startDate !== undefined) set.start_date = body.startDate;
      if (body.endDate !== undefined) set.end_date = body.endDate;
      if (body.allDay !== undefined) set.all_day = body.allDay;

      const merged = {
        all_day: (set.all_day as boolean | undefined) ?? cur.all_day,
        start_local:
          set.start_local !== undefined
            ? (set.start_local as string | null)
            : localOf(cur.start_local),
        end_local:
          set.end_local !== undefined ? (set.end_local as string | null) : localOf(cur.end_local),
        start_date:
          set.start_date !== undefined ? (set.start_date as string | null) : cur.start_date,
        end_date: set.end_date !== undefined ? (set.end_date as string | null) : cur.end_date,
        timezone: (set.timezone as string | undefined) ?? cur.timezone,
        rrule: cur.rrule,
      };
      Object.assign(set, derivedColumns(seriesOf(merged as Selectable<Registry>)));

      const updated = await trx
        .updateTable('registry')
        .set(set as never)
        .where('id', '=', id)
        .returningAll()
        .executeTakeFirstOrThrow();
      return toRegistryEntity(updated);
    });
  });
}
