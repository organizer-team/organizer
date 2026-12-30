import { Area, Folder, Project } from '@organizer/shared';
import type { RowOf } from './store.js';

/** Row → API mappers of projects, areas and folders (ADR-019); items are in `routes/content.ts`. */

const iso = (v: Date | string) => new Date(v).toISOString();
const isoOrNull = (v: Date | string | null) => (v === null ? null : iso(v));

/** Fields every content object has (E5). */
function base(row: RowOf['project'] | RowOf['area'] | RowOf['folder']) {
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

/** activity_at; a revision snapshot written before the column existed falls back to updated_at. */
const activityOf = (r: RowOf['project'] | RowOf['area']) => iso(r.activity_at ?? r.updated_at);

/** The card column (0011); a revision snapshot written before the column existed: 0 (left). */
const columnOf = (r: RowOf['project'] | RowOf['area']) =>
  ((r as { column?: number | null }).column ?? 0) === 1 ? 1 : 0;

/** `deadline` is a `date`: pg returns it as `YYYY-MM-DD` (createDb), as does a revision snapshot. */
export const toProject = (r: RowOf['project']): Project =>
  Project.parse({
    ...base(r),
    title: r.title,
    description: r.description,
    deadline: r.deadline,
    status: r.status,
    completedAt: r.completed_at === null ? null : iso(r.completed_at),
    position: r.position,
    column: columnOf(r),
    activityAt: activityOf(r),
  });

export const toArea = (r: RowOf['area']): Area =>
  Area.parse({
    ...base(r),
    title: r.title,
    description: r.description,
    position: r.position,
    column: columnOf(r),
    activityAt: activityOf(r),
  });

export const toFolder = (r: RowOf['folder']): Folder =>
  Folder.parse({ ...base(r), parentId: r.parent_id, title: r.title, position: r.position });

/** API field of a PATCH body → the columns it writes (for the conflict check). */
export const PARA_FIELD_COLUMNS = {
  project: { title: ['title'], description: ['description'], deadline: ['deadline'] },
  area: { title: ['title'], description: ['description'] },
  folder: { title: ['title'] },
} as const;
