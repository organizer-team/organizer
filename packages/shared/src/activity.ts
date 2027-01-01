import { z } from 'zod';
import { ListQuery, TimeZone } from './content.js';
import { IsoDate } from './para.js';

// Activity feed (ADR-028, AC-01 to AC-05): `GET /api/activity`, a feed of what happened in my spaces,
// newest first, from three sources: routine completions (`task_completions`), entity revisions and
// `link_log`.

const Timestamp = z.iso.datetime({ offset: true });

/**
 * The entry kinds; also the values of the `types` filter (`completion` includes `completion_undone`,
 * the undo of a routine completion).
 */
export const ActivityKind = z.enum([
  'completion',
  'completion_undone',
  'created',
  'edited',
  'link',
  'trash',
  'archive',
]);
export type ActivityKind = z.infer<typeof ActivityKind>;

const Flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const commaList = z
  .string()
  .max(4000)
  .transform((v) => v.split(','));

/**
 * `?spaceId&allSpaces&who&types&from&to&tz&limit&cursor`. `spaceId` is required unless
 * `allSpaces=true` (then it is ignored); `who`: comma list of `me` and user ids (former members too),
 * absent = everyone; `types`: comma list of kinds, absent = all; `from` / `to`: dates in `tz` (`to`
 * exclusive), `tz` (IANA) required with either of them, `to` after `from`.
 */
export const ActivityQuery = ListQuery.extend({
  spaceId: z.uuid().optional(),
  allSpaces: Flag.optional(),
  who: commaList
    .pipe(
      z
        .array(z.union([z.uuid(), z.literal('me')]))
        .min(1)
        .max(100),
    )
    .optional(),
  types: commaList.pipe(z.array(ActivityKind).min(1).max(7)).optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  tz: TimeZone.optional(),
})
  .refine((q) => q.allSpaces === true || q.spaceId !== undefined, { path: ['spaceId'] })
  .refine((q) => (q.from === undefined && q.to === undefined) || q.tz !== undefined, {
    path: ['tz'],
  })
  .refine((q) => q.from === undefined || q.to === undefined || q.from < q.to, { path: ['to'] });
export type ActivityQuery = z.infer<typeof ActivityQuery>;

/** Who did it (shown name; a deleted account is "Deleted user"). */
export const ActivityActor = z.object({
  id: z.uuid(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
});
export type ActivityActor = z.infer<typeof ActivityActor>;

export const ActivityTargetType = z.enum([
  'space',
  'project',
  'area',
  'folder',
  'document',
  'task',
  'event',
  'inbox',
]);
export type ActivityTargetType = z.infer<typeof ActivityTargetType>;

/**
 * The object an entry is about, as it is now: `state` `live` | `archived` (openable), `trashed` (title
 * shown, not a link) or `deleted` (purged or no access: title "Deleted", not a link).
 */
export const ActivityTarget = z.object({
  type: ActivityTargetType,
  id: z.uuid(),
  title: z.string(),
  state: z.enum(['live', 'archived', 'trashed', 'deleted']),
  /**
   * An inbox entry's first non-blank line of text (trimmed, ≤ 200), sent for an untitled one so the
   * client can label it (`inboxEntryLabel`); absent otherwise.
   */
  firstLine: z.string().optional(),
});
export type ActivityTarget = z.infer<typeof ActivityTarget>;

/** Undo of a routine completion: `POST /api/tasks/:taskId/completions/:completionId/undo`. */
export const ActivityUndoRoutine = z.object({
  kind: z.literal('routine'),
  taskId: z.uuid(),
  completionId: z.uuid(),
  baseVersion: z.number().int().positive(),
});
/** Undo of a one-off completion: `PATCH /api/tasks/:taskId { baseVersion, status }`. */
export const ActivityUndoTask = z.object({
  kind: z.literal('task'),
  taskId: z.uuid(),
  baseVersion: z.number().int().positive(),
  status: z.enum(['todo', 'in_progress']),
});
export const ActivityUndo = z.discriminatedUnion('kind', [ActivityUndoRoutine, ActivityUndoTask]);
export type ActivityUndo = z.infer<typeof ActivityUndo>;

const Base = {
  /** Stable, source-prefixed: `c:<completion id>`, `r:<revision id>`, `l:<link_log id>`. */
  id: z.string().regex(/^[crl]:[0-9a-f-]+$/),
  at: Timestamp,
  actors: z.array(ActivityActor),
  spaceId: z.uuid(),
  spaceName: z.string(),
  target: ActivityTarget.nullable(),
};

export const ActivityCompletionEntry = z.object({
  ...Base,
  kind: z.literal('completion'),
  details: z.object({
    isRoutine: z.boolean(),
    dueDate: IsoDate.nullable(),
    nextDueDate: IsoDate.nullable(),
    /** Absent for a one-off completion; null for a completion that was undone since. */
    completionId: z.uuid().nullable().optional(),
    /** Total tracked duration in seconds from time logs linked to this completion. */
    durationSeconds: z.number().int().nonnegative().optional(),
  }),
  undo: ActivityUndo.nullable(),
  /** An older completion of a routine with a later one: undo the later one first. */
  undoBlockedByLater: z.boolean(),
});

const NoUndo = { undo: z.null(), undoBlockedByLater: z.literal(false) };

/** The undo of a task completion (`undo_task_completion`): the task returned to `dueDate`. */
export const ActivityCompletionUndoneEntry = z.object({
  ...Base,
  kind: z.literal('completion_undone'),
  details: z.object({
    isRoutine: z.boolean(),
    dueDate: IsoDate.nullable(),
    completionId: z.uuid().nullable(),
  }),
  ...NoUndo,
});

export const ActivityCreatedEntry = z.object({
  ...Base,
  kind: z.literal('created'),
  details: z.object({}),
  ...NoUndo,
});
export const ActivityEditedEntry = z.object({
  ...Base,
  kind: z.literal('edited'),
  details: z.object({
    changedFields: z.array(z.string()),
    restoredFrom: z.number().int().optional(),
  }),
  ...NoUndo,
});
const LinkEnd = z.object({
  type: ActivityTargetType,
  id: z.uuid(),
  title: z.string(),
  state: ActivityTarget.shape.state,
});
export const ActivityLinkEntry = z.object({
  ...Base,
  kind: z.literal('link'),
  details: z.object({ op: z.enum(['linked', 'unlinked']), owner: LinkEnd, other: LinkEnd }),
  ...NoUndo,
});
export const ActivityTrashEntry = z.object({
  ...Base,
  kind: z.literal('trash'),
  details: z.object({ op: z.enum(['trashed', 'restored']) }),
  ...NoUndo,
});
export const ActivityArchiveEntry = z.object({
  ...Base,
  kind: z.literal('archive'),
  details: z.object({ op: z.enum(['archived', 'unarchived']) }),
  ...NoUndo,
});

export const ActivityEntry = z.discriminatedUnion('kind', [
  ActivityCompletionEntry,
  ActivityCompletionUndoneEntry,
  ActivityCreatedEntry,
  ActivityEditedEntry,
  ActivityLinkEntry,
  ActivityTrashEntry,
  ActivityArchiveEntry,
]);
export type ActivityEntry = z.infer<typeof ActivityEntry>;

export const ActivityPage = z.object({
  items: z.array(ActivityEntry),
  nextCursor: z.string().nullable(),
});
export type ActivityPage = z.infer<typeof ActivityPage>;
