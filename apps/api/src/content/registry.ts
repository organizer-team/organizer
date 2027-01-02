import type { DB, Registry } from '@organizer/db';
import { RegistryEntity } from '@organizer/shared';
import { sql, type Selectable, type Transaction } from 'kysely';
import { editConflict, invalidRequest, notFound } from '../errors.js';
import { conflictingFields } from './conflict.js';
import { localOf } from './events.js';

export type RegistryRow = Selectable<Registry>;

export const iso = (d: Date | string | null | undefined): string | null => {
  if (d === null || d === undefined) return null;
  if (d instanceof Date) return d.toISOString();
  return new Date(d).toISOString();
};

export const isoRequired = (d: Date | string): string =>
  d instanceof Date ? d.toISOString() : new Date(d).toISOString();

export function toRegistryEntity(row: RegistryRow): RegistryEntity {
  return RegistryEntity.parse({
    id: row.id,
    spaceId: row.space_id,
    parentId: row.parent_id,
    paraRole: row.para_role,
    title: row.title,
    description: row.description,
    position: row.position,
    column: row.column === 1 ? 1 : 0,
    homeChangedAt: isoRequired(row.home_changed_at),
    activityAt: isoRequired(row.activity_at),
    hasDoc: Boolean(row.has_doc),
    contentText: row.content_text,
    contentUpdatedAt: iso(row.content_updated_at),
    isTask: row.is_task,
    task: row.is_task
      ? {
          defaultAssigneeIds: row.default_assignee_ids ?? [],
          repeatRule: row.repeat_rule,
          repeatStart: row.repeat_start,
          repeatMode: row.repeat_mode,
        }
      : null,
    event:
      row.calendar_id !== null
        ? {
            calendarId: row.calendar_id,
            allDay: row.all_day,
            startLocal: localOf(row.start_local),
            endLocal: localOf(row.end_local),
            startDate: row.start_date,
            endDate: row.end_date,
            timezone: row.timezone,
            rrule: row.rrule,
            exceptions:
              row.exceptions && typeof row.exceptions === 'object' && !Array.isArray(row.exceptions)
                ? (row.exceptions as Record<string, unknown>)
                : {},
            location: row.location,
            startAt: iso(row.start_at),
            endAt: iso(row.end_at),
            recurrenceEndAt: iso(row.recurrence_end_at),
          }
        : null,
    project:
      row.para_role === 'project'
        ? {
            projectStatus: row.project_status ?? 'active',
            deadline: row.deadline,
          }
        : null,
    version: row.version,
    createdAt: isoRequired(row.created_at),
    createdBy: row.created_by,
    updatedAt: isoRequired(row.updated_at),
    updatedBy: row.updated_by,
    archivedAt: iso(row.archived_at),
    archivedBy: row.archived_by,
    deletedAt: iso(row.deleted_at),
    deletedBy: row.deleted_by,
  });
}

export const REGISTRY_FIELD_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  title: ['title'],
  description: ['description'],
  parentId: ['parent_id'],
  paraRole: ['para_role'],
  position: ['position'],
  column: ['column'],
  isTask: ['is_task'],
  task: ['default_assignee_ids', 'repeat_rule', 'repeat_start', 'repeat_mode'],
  event: [
    'calendar_id',
    'all_day',
    'start_local',
    'end_local',
    'start_date',
    'end_date',
    'timezone',
    'rrule',
    'exceptions',
    'location',
  ],
  project: ['project_status', 'deadline'],
};

/**
 * Loads a registry row for update; throws 404 if not visible/missing.
 */
export async function lockRegistryRow(trx: Transaction<DB>, id: string): Promise<RegistryRow> {
  const row = await trx
    .selectFrom('registry')
    .selectAll()
    .where('id', '=', id)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw notFound();
  return row;
}

/**
 * Checks `baseVersion` against `row.version`. If stale, computes changed fields from `revisions`
 * and throws 409 conflict if any requested field overlaps (or if `requested` is empty / strict).
 */
export async function checkRegistryVersion(
  trx: Transaction<DB>,
  row: RegistryRow,
  baseVersion: number,
  requested: readonly string[],
  strict = false,
): Promise<void> {
  if (baseVersion > row.version) throw invalidRequest();
  if (baseVersion === row.version) return;
  if (strict) {
    throw editConflict(toRegistryEntity(row), [...requested]);
  }
  const revRows = await sql<{ changed_fields: string[] }>`
    select changed_fields
      from revisions
     where entity_type = 'registry'
       and entity_id = ${row.id}
       and version > ${baseVersion}
  `.execute(trx);
  const changed = revRows.rows.flatMap((r) => r.changed_fields ?? []);
  const conflicts = conflictingFields(requested, changed, REGISTRY_FIELD_COLUMNS);
  if (conflicts.length > 0) {
    throw editConflict(toRegistryEntity(row), conflicts);
  }
}

/**
 * Ensures the caller can see the space (and it is not deleted), otherwise 404.
 */
export async function requireLiveSpace(trx: Transaction<DB>, spaceId: string): Promise<void> {
  const space = await trx
    .selectFrom('spaces')
    .select('id')
    .where('id', '=', spaceId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!space) throw notFound();
}
