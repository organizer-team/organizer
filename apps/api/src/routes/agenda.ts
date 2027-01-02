import type { DB } from '@organizer/db';
import {
  AGENDA_DAY_MAX,
  AGENDA_OVERDUE_MAX,
  AgendaDeadline,
  AgendaEvent,
  AgendaItem,
  AgendaLink,
  AgendaQuery,
  AgendaResponse,
  AgendaTask,
} from '@organizer/shared';
import type { FastifyInstance } from 'fastify';
import type { Kysely, Transaction } from 'kysely';
import { z } from 'zod';
import { withUserTx } from '../db/with-user-tx.js';
import { invalidRequest } from '../errors.js';
import { addDays, localDay } from '../content/agenda-days.js';
import { iso, requireLiveSpace } from '../content/registry.js';
import { expandRegistryEvent } from './calendar.js';
import { toTaskStatus } from './tasks.js';

const SpaceIdParams = z.object({ spaceId: z.uuid() });

async function loadLinksForEntities(
  trx: Transaction<DB>,
  spaceId: string,
  entityIds: string[],
): Promise<Map<string, AgendaLink[]>> {
  if (entityIds.length === 0) return new Map();
  const links = await trx
    .selectFrom('entity_links')
    .select(['source_id', 'target_id'])
    .where('space_id', '=', spaceId)
    .where((eb) => eb.or([eb('source_id', 'in', entityIds), eb('target_id', 'in', entityIds)]))
    .execute();

  const neighborIds = new Set<string>();
  const adj = new Map<string, Set<string>>();
  for (const l of links) {
    if (entityIds.includes(l.source_id)) {
      neighborIds.add(l.target_id);
      const s = adj.get(l.source_id) ?? new Set();
      s.add(l.target_id);
      adj.set(l.source_id, s);
    }
    if (entityIds.includes(l.target_id)) {
      neighborIds.add(l.source_id);
      const s = adj.get(l.target_id) ?? new Set();
      s.add(l.source_id);
      adj.set(l.target_id, s);
    }
  }
  if (neighborIds.size === 0) return new Map();

  const targets = await trx
    .selectFrom('registry')
    .select(['id', 'title', 'para_role'])
    .where('id', 'in', [...neighborIds])
    .where('deleted_at', 'is', null)
    .execute();
  const targetMap = new Map(
    targets.map((t) => [
      t.id,
      AgendaLink.parse({ id: t.id, title: t.title, paraRole: t.para_role }),
    ]),
  );

  const out = new Map<string, AgendaLink[]>();
  for (const [eid, nids] of adj.entries()) {
    const arr: AgendaLink[] = [];
    for (const nid of nids) {
      const t = targetMap.get(nid);
      if (t) arr.push(t);
    }
    out.set(eid, arr);
  }
  return out;
}

export function registerAgendaRoutes(
  app: FastifyInstance,
  db: Kysely<DB>,
  now: () => number = () => Date.now(),
): void {
  app.get('/api/spaces/:spaceId/agenda', async (request) => {
    const params = SpaceIdParams.safeParse(request.params);
    if (!params.success) throw invalidRequest();
    const parsedQuery = AgendaQuery.safeParse(request.query);
    if (!parsedQuery.success) throw invalidRequest();

    const { spaceId } = params.data;
    const query = parsedQuery.data;
    const day = localDay(query.tz, now());
    const types = new Set(query.types ?? ['tasks', 'events', 'deadlines']);
    const showDone = query.showDone ?? false;
    const showTomorrow = query.showTomorrow ?? true;

    return withUserTx(db, request.user!.id, async (trx) => {
      await requireLiveSpace(trx, spaceId);

      const overdueItems: Array<AgendaTask | AgendaDeadline> = [];
      const todayItems: AgendaItem[] = [];
      const tomorrowItems: AgendaItem[] = [];
      const entityIds = new Set<string>();

      // 1. Tasks
      if (types.has('tasks')) {
        const endDate = showTomorrow ? day.tomorrow : day.today;
        let tq = trx
          .selectFrom('task_instances as ti')
          .innerJoin('registry as r', 'r.id', 'ti.entity_id')
          .innerJoin('task_statuses as ts', 'ts.id', 'ti.status_id')
          .select([
            'ti.id as instance_id',
            'ti.space_id',
            'ti.entity_id',
            'ti.status_id',
            'ti.due_date',
            'ti.completed_at',
            'ti.completed_by',
            'ti.version',
            'r.title',
            'r.para_role',
            'r.repeat_rule',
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
          .where('ti.due_date', 'is not', null)
          .where('ti.due_date', '<=', endDate);

        if (!showDone) {
          tq = tq.where('ts.category', 'in', ['open', 'in_progress']);
        }

        const rows = await tq.orderBy('ti.due_date', 'asc').orderBy('ti.id', 'asc').execute();

        const instIds = rows.map((r) => r.instance_id);
        const assigneeRows =
          instIds.length > 0
            ? await trx
                .selectFrom('task_instance_assignees as tia')
                .innerJoin('users as u', 'u.id', 'tia.user_id')
                .leftJoin('space_members as sm', (join) =>
                  join
                    .onRef('sm.space_id', '=', 'tia.space_id')
                    .onRef('sm.user_id', '=', 'tia.user_id'),
                )
                .select([
                  'tia.instance_id',
                  'u.id as user_id',
                  'u.shown_name',
                  'u.avatar_url',
                  'sm.user_id as active_member_id',
                ])
                .where('tia.instance_id', 'in', instIds)
                .execute()
            : [];

        const assigneesByInst = new Map<
          string,
          Array<{ id: string; name: string; avatarUrl: string | null; former: boolean }>
        >();
        for (const a of assigneeRows) {
          const list = assigneesByInst.get(a.instance_id) ?? [];
          list.push({
            id: a.user_id,
            name: a.shown_name,
            avatarUrl: a.avatar_url,
            former: a.active_member_id === null,
          });
          assigneesByInst.set(a.instance_id, list);
        }

        for (const r of rows) {
          entityIds.add(r.entity_id);
          const item: AgendaTask = {
            kind: 'task',
            entityId: r.entity_id,
            instanceId: r.instance_id,
            title: r.title,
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
            dueDate: r.due_date,
            completedAt: iso(r.completed_at),
            completedBy: r.completed_by,
            isRoutine: Boolean(r.repeat_rule),
            assignees: assigneesByInst.get(r.instance_id) ?? [],
            version: r.version,
            paraRole: r.para_role,
            links: [],
          };

          if (r.due_date! < day.today) {
            if (r.status_category === 'open' || r.status_category === 'in_progress') {
              overdueItems.push(item);
            }
          } else if (r.due_date === day.today) {
            todayItems.push(item);
          } else if (showTomorrow && r.due_date === day.tomorrow) {
            tomorrowItems.push(item);
          }
        }
      }

      // 2. Events
      if (types.has('events')) {
        const rangeEnd = showTomorrow ? day.dayAfterStart : day.tomorrowStart;
        const rows = await trx
          .selectFrom('registry')
          .selectAll()
          .where('space_id', '=', spaceId)
          .where('deleted_at', 'is', null)
          .where('archived_at', 'is', null)
          .where('calendar_id', 'is not', null)
          .where('start_at', '<', rangeEnd)
          .where((eb) =>
            eb.or([
              eb('end_at', '>', day.todayStart),
              eb('recurrence_end_at', 'is', null),
              eb('recurrence_end_at', '>=', day.todayStart),
            ]),
          )
          .execute();

        const rangeEndDate = showTomorrow ? addDays(day.tomorrow, 1) : day.tomorrow;
        for (const row of rows) {
          const occs = expandRegistryEvent(row, day.todayStart, rangeEnd, day.today, rangeEndDate);
          for (const occ of occs) {
            entityIds.add(occ.entityId);
            const startsMs = Date.parse(occ.startsAt);
            const endsMs = Date.parse(occ.endsAt);
            const ended = endsMs <= day.now.getTime();
            const base: AgendaEvent = {
              kind: 'event',
              ...occ,
              dayIndex: 1,
              dayCount: 1,
              ended,
              links: [],
            };
            if (startsMs < day.tomorrowStart.getTime() && endsMs > day.todayStart.getTime()) {
              todayItems.push(base);
            }
            if (
              showTomorrow &&
              startsMs < day.dayAfterStart.getTime() &&
              endsMs > day.tomorrowStart.getTime()
            ) {
              tomorrowItems.push(base);
            }
          }
        }
      }

      // 3. Project deadlines
      if (types.has('deadlines')) {
        const endDate = showTomorrow ? day.tomorrow : day.today;
        const rows = await trx
          .selectFrom('registry')
          .select(['id', 'title', 'deadline', 'project_status'])
          .where('space_id', '=', spaceId)
          .where('deleted_at', 'is', null)
          .where('archived_at', 'is', null)
          .where('para_role', '=', 'project')
          .where('deadline', 'is not', null)
          .where('deadline', '<=', endDate)
          .execute();

        for (const r of rows) {
          if (!r.deadline) continue;
          entityIds.add(r.id);
          const item: AgendaDeadline = {
            kind: 'deadline',
            entityId: r.id,
            title: r.title,
            deadline: r.deadline,
            projectStatus: r.project_status ?? 'active',
            links: [],
          };
          if (r.deadline < day.today) {
            if (item.projectStatus === 'active') overdueItems.push(item);
          } else if (r.deadline === day.today) {
            todayItems.push(item);
          } else if (showTomorrow && r.deadline === day.tomorrow) {
            tomorrowItems.push(item);
          }
        }
      }

      // Attach links
      const linksMap = await loadLinksForEntities(trx, spaceId, [...entityIds]);
      const attach = <T extends { entityId: string; links: AgendaLink[] }>(list: T[]) => {
        for (const item of list) {
          item.links = linksMap.get(item.entityId) ?? [];
        }
      };
      attach(overdueItems);
      attach(todayItems);
      attach(tomorrowItems);

      const overdueTotal = overdueItems.length;
      return AgendaResponse.parse({
        todayDate: day.today,
        tomorrowDate: day.tomorrow,
        overdue: overdueItems.slice(0, AGENDA_OVERDUE_MAX),
        overdueTotal,
        today: todayItems.slice(0, AGENDA_DAY_MAX),
        tomorrow: tomorrowItems.slice(0, AGENDA_DAY_MAX),
        truncated: {
          today: todayItems.length > AGENDA_DAY_MAX,
          tomorrow: tomorrowItems.length > AGENDA_DAY_MAX,
        },
      });
    });
  });
}
