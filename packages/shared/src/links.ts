import { z } from 'zod';
import {
  AnyItem,
  BaseVersion,
  ItemHome,
  page,
  Position,
  RevisionSummary,
  TaskStatus,
} from './content.js';
import { Area, CreateProjectBody, ItemType, Project, ProjectStatus } from './para.js';

// Links (ADR-020, para-model.md b.4, g, i.1, i.2): project ↔ area, project/area/folder → item. A link
// is not an entity (no version); adds and removes are logged in `link_log`.

const Timestamp = z.iso.datetime({ offset: true });

export const LinkFromType = z.enum(['project', 'area', 'folder']);
export type LinkFromType = z.infer<typeof LinkFromType>;
export const LinkToType = z.enum(['area', 'document', 'task', 'event', 'inbox']);
export type LinkToType = z.infer<typeof LinkToType>;

export const LinkFrom = z.strictObject({ type: LinkFromType, id: z.uuid() });
export type LinkFrom = z.infer<typeof LinkFrom>;
/**
 * The target of a new link. `type` is optional (2026-12-28): given, it must be the target's live
 * kind (else 404); absent, the API takes the kind from the registry (`entities`).
 */
export const LinkTo = z.strictObject({ type: LinkToType.optional(), id: z.uuid() });
export type LinkTo = z.infer<typeof LinkTo>;

/**
 * Allowed pairs: project → area, and project, area or folder → document, task or event. Without
 * `to.type` the API checks the pair once it knows the kind.
 */
export const linkPairAllowed = (b: { from: LinkFrom; to: LinkTo }) =>
  b.to.type === 'area' ? b.from.type === 'project' : true;

/** One link to add (`POST /api/links/batch`). */
export const LinkPair = z.strictObject({ from: LinkFrom, to: LinkTo }).refine(linkPairAllowed);
export type LinkPair = z.infer<typeof LinkPair>;

/** `POST /api/links`; `position` is the owner's (`from`) side; absent: appended. */
export const CreateLinkBody = z
  .strictObject({ from: LinkFrom, to: LinkTo, position: Position.optional() })
  .refine(linkPairAllowed);
export type CreateLinkBody = z.infer<typeof CreateLinkBody>;

/**
 * A link. `position` is the order in the owner (`from`); `toPosition` only for project ↔ area: the
 * project's order in the area.
 */
export const Link = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  from: z.object({ type: LinkFromType, id: z.uuid() }),
  to: z.object({ type: LinkToType, id: z.uuid() }),
  position: z.string(),
  toPosition: z.string().optional(),
});
export type Link = z.infer<typeof Link>;

/**
 * `PATCH /api/links/:id`: `{ position }`, or for project ↔ area `{ side, position }` (`side` required
 * there and forbidden otherwise: checked by the API).
 */
export const UpdateLinkBody = z.strictObject({
  side: z.enum(['project', 'area']).optional(),
  position: Position,
});
export type UpdateLinkBody = z.infer<typeof UpdateLinkBody>;

/** Most entries (adds plus removes) of one `POST /api/links/batch`. */
export const MAX_LINK_BATCH = 100;

/** `POST /api/links/batch`: adds, then removes, each on its own (never all-or-nothing). */
export const LinkBatchBody = z
  .strictObject({
    add: z.array(LinkPair).default([]),
    remove: z.array(z.uuid()).default([]),
  })
  .refine((b) => b.add.length + b.remove.length <= MAX_LINK_BATCH);
export type LinkBatchBody = z.infer<typeof LinkBatchBody>;

/** One batch entry's result: `{ ok: true, link }` (add), `{ ok: true }` (remove) or `{ error }`. */
export const LinkBatchResult = z.union([
  z.object({ ok: z.literal(true), link: Link.optional() }),
  z.object({ error: z.string() }),
]);
export type LinkBatchResult = z.infer<typeof LinkBatchResult>;
export const LinkBatchResponse = z.object({ results: z.array(LinkBatchResult) });
export type LinkBatchResponse = z.infer<typeof LinkBatchResponse>;

/** Path `:logId` of `POST /api/link-log/:logId/undo`: a positive integer. */
export const LinkLogParams = z.object({
  logId: z
    .string()
    .regex(/^[1-9][0-9]{0,14}$/)
    .transform(Number),
});
export type LinkLogParams = z.infer<typeof LinkLogParams>;

/** `POST /api/link-log/:logId/undo`: the re-added link, or null when the undo removed one. */
export const UndoLinkResponse = z.object({ link: Link.nullable() });
export type UndoLinkResponse = z.infer<typeof UndoLinkResponse>;

// ---------------------------------------------------------------- lists (i.1)

/**
 * One linked end of a list: the link (`linkId`, `position` in the list's order; `otherPosition` the
 * other side of a project ↔ area link) and the end's summary.
 */
const Linked = {
  linkId: z.uuid(),
  position: z.string(),
  otherPosition: z.string().optional(),
  id: z.uuid(),
  title: z.string(),
};
export const LinkedProject = z.object({
  ...Linked,
  type: z.literal('project'),
  status: ProjectStatus,
  /** The project's deadline (`YYYY-MM-DD` or null); on an area's project entries only. */
  deadline: z.string().nullable().optional(),
});
export type LinkedProject = z.infer<typeof LinkedProject>;
export const LinkedArea = z.object({ ...Linked, type: z.literal('area') });
export type LinkedArea = z.infer<typeof LinkedArea>;
/** A linked item (documents, tasks, events, inbox entries); task entries also carry the task's `status` and `version` (read only). */
export const LinkedItem = z.object({
  ...Linked,
  type: ItemType,
  status: TaskStatus.optional(),
  version: z.number().int().positive().optional(),
  /** Task entries: due date (`YYYY-MM-DD` or null), repeat rule (null: not a routine), assignee. */
  dueDate: z.string().nullable().optional(),
  repeatRule: z.string().nullable().optional(),
  assigneeId: z.uuid().nullable().optional(),
  /** Document entries: the last metadata or content change. */
  updatedAt: z.string().optional(),
  /** Event entries: the first occurrence (derived instants; all-day: `startDate`). */
  startsAt: z.string().optional(),
  endsAt: z.string().optional(),
  allDay: z.boolean().optional(),
  startDate: z.string().nullable().optional(),
  /** Inbox entries: the first non-blank line of the text (for an entry without a title). */
  firstLine: z.string().optional(),
  /** The item's home (project and area lists): `inbox` marks a configured, unsent item (PR 13). */
  home: ItemHome.optional(),
});
export type LinkedItem = z.infer<typeof LinkedItem>;

/**
 * How many links of the list are hidden because their other end is archived (itself or under an
 * archived folder) and not in the trash (para-model i.1).
 */
const HiddenArchivedCount = z.number().int().min(0);

/** `GET /api/projects/:id/links`: in the project's order; active ends only. */
export const ProjectLinksResponse = z.object({
  areas: z.array(LinkedArea),
  items: z.array(LinkedItem),
  hiddenArchivedCount: HiddenArchivedCount,
});
export type ProjectLinksResponse = z.infer<typeof ProjectLinksResponse>;

/** `GET /api/areas/:id/links`: in the area's order; active ends only. */
export const AreaLinksResponse = z.object({
  projects: z.array(LinkedProject),
  items: z.array(LinkedItem),
  hiddenArchivedCount: HiddenArchivedCount,
});
export type AreaLinksResponse = z.infer<typeof AreaLinksResponse>;

/** An item's chip of a project or area: `archived` (itself archived, not trashed) is shown greyed. */
export const ItemChipProject = LinkedProject.extend({ archived: z.boolean() });
export type ItemChipProject = z.infer<typeof ItemChipProject>;
export const ItemChipArea = LinkedArea.extend({ archived: z.boolean() });
export type ItemChipArea = z.infer<typeof ItemChipArea>;

/**
 * `GET /api/documents|tasks|events/:id/links`: the item's home (`folderPath` root → leaf, empty in
 * the Inbox and at the Resources root) and the active projects and areas it is linked to
 * (`position`: its order in that project or area).
 */
export const ItemLinksResponse = z.object({
  home: z.object({
    type: ItemHome,
    folderPath: z.array(z.object({ id: z.uuid(), title: z.string() })),
  }),
  projects: z.array(ItemChipProject),
  areas: z.array(ItemChipArea),
});
export type ItemLinksResponse = z.infer<typeof ItemLinksResponse>;

// ---------------------------------------------------------------- history (g)

/**
 * A link change in the history of a project, area or folder. `target` is the other end (for an
 * area's view of a project ↔ area link: the project). Undo with `POST /api/link-log/:logId/undo`.
 */
export const LinkHistoryEntry = z.object({
  kind: z.literal('link'),
  op: z.enum(['linked', 'unlinked']),
  target: z.object({
    type: z.enum(['project', 'area', 'document', 'task', 'event', 'inbox']),
    id: z.uuid(),
  }),
  authorIds: z.array(z.uuid()),
  createdAt: Timestamp,
  logId: z.number().int().positive(),
});
export type LinkHistoryEntry = z.infer<typeof LinkHistoryEntry>;

/** `GET /api/projects|areas|folders/:id/revisions`: revisions and link changes, newest first. */
export const HistoryEntry = z.union([RevisionSummary, LinkHistoryEntry]);
export type HistoryEntry = z.infer<typeof HistoryEntry>;
export const HistoryPage = page(HistoryEntry);
export type HistoryPage = z.infer<typeof HistoryPage>;

// ---------------------------------------------------------------- escalate

/**
 * `POST /api/items/:id/escalate` (capture-classify.md 5.5, ADR-032): a new project or area linked to
 * the item. `baseVersion` is required for an inbox entry (it first becomes a document) and ignored
 * otherwise (checked by the API); `deadline` and `areaIds` only with `to: "project"`.
 */
export const EscalateBody = z
  .strictObject({
    to: z.enum(['project', 'area']),
    title: CreateProjectBody.shape.title,
    description: CreateProjectBody.shape.description,
    deadline: CreateProjectBody.shape.deadline,
    areaIds: CreateProjectBody.shape.areaIds,
    baseVersion: BaseVersion.optional(),
  })
  .refine((b) => b.to === 'project' || (b.deadline === undefined && b.areaIds === undefined));
export type EscalateBody = z.infer<typeof EscalateBody>;

/** The answer (201): the new project or area, the link to the item, the item in its (new) kind's shape. */
export const EscalateResult = z.union([
  z.object({ project: Project, link: Link, item: AnyItem }),
  z.object({ area: Area, link: Link, item: AnyItem }),
]);
export type EscalateResult = z.infer<typeof EscalateResult>;
