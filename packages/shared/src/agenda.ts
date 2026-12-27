import { z } from 'zod';
import { TaskStatus, TimeZone } from './content.js';
import { IsoDate, ProjectStatus } from './para.js';

// Agenda API (NV-13, NV-14; decisions 43, 50): `GET /api/spaces/:id/agenda`.

const Timestamp = z.iso.datetime({ offset: true });

/** Most overdue entries returned (`overdueTotal` counts them all). */
export const AGENDA_OVERDUE_MAX = 50;
/** Most entries of Today and of Tomorrow (then `truncated.today` / `truncated.tomorrow`). */
export const AGENDA_DAY_MAX = 200;

/** The entry types of the Agenda filter (NV-14 c1); `tasks` also covers routine completions. */
export const AgendaType = z.enum(['tasks', 'events', 'deadlines']);
export type AgendaType = z.infer<typeof AgendaType>;

const Flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const commaList = z
  .string()
  .max(4000)
  .transform((v) => v.split(','));

/**
 * `?tz&types&assignees&links&notLinked&showDone&showPast&showTomorrow`. `tz` (required): an IANA zone,
 * unknown 400; every day boundary is local midnight in it. Filters (all optional, default: show
 * everything; applied before the caps and to `overdueTotal`):
 * - `types`: comma list of `tasks` (tasks and routine completions), `events`, `deadlines`;
 * - `assignees`: comma list of `me`, user ids (former members too) and `unassigned`; filters tasks (by
 *   assignee) and routine completions (by who completed them; `unassigned` matches none); events and
 *   deadlines are never filtered by person;
 * - `links` (project or area ids) and `notLinked=true`: only entries linked directly to a listed
 *   project or area, plus (`notLinked`) entries linked to none; a deadline matches when its project
 *   or one of its areas is listed (`notLinked` never adds deadlines);
 * - `showDone=false`: no done tasks, no routine completions; `showPast=false`: no ended events in
 *   Today; `showTomorrow=false`: `tomorrow` is `[]`.
 */
export const AgendaQuery = z.object({
  tz: TimeZone,
  types: commaList.pipe(z.array(AgendaType).min(1).max(3)).optional(),
  assignees: commaList
    .pipe(
      z
        .array(z.union([z.uuid(), z.enum(['me', 'unassigned'])]))
        .min(1)
        .max(100),
    )
    .optional(),
  links: commaList.pipe(z.array(z.uuid()).min(1).max(100)).optional(),
  notLinked: Flag.optional(),
  showDone: Flag.optional(),
  showPast: Flag.optional(),
  showTomorrow: Flag.optional(),
});
export type AgendaQuery = z.infer<typeof AgendaQuery>;

/** A project or area an entry is linked to directly (active ones only). */
export const AgendaLink = z.object({
  id: z.uuid(),
  title: z.string(),
  kind: z.enum(['project', 'area']),
});
export type AgendaLink = z.infer<typeof AgendaLink>;

const Links = z.array(AgendaLink);

/** The item's home (`inbox` | `resources`), for a row's location when it has no links. */
const Home = z.enum(['inbox', 'resources']);

/** A task (due on the day, completed on it, or overdue; a routine once with its current due date). */
export const AgendaTask = z.object({
  kind: z.literal('task'),
  id: z.uuid(),
  title: z.string(),
  status: TaskStatus,
  done: z.boolean(),
  dueDate: IsoDate.nullable(),
  completedAt: Timestamp.nullable(),
  completedBy: z.uuid().nullable(),
  isRoutine: z.boolean(),
  assignee: z
    .object({
      id: z.uuid(),
      name: z.string(),
      avatarUrl: z.string().nullable(),
      former: z.boolean(),
    })
    .nullable(),
  version: z.number().int(),
  home: Home,
  links: Links,
});
export type AgendaTask = z.infer<typeof AgendaTask>;

/** A routine completed today (from the completion log): a done row besides the routine itself. */
export const AgendaRoutineCompletion = z.object({
  kind: z.literal('routine_completion'),
  /** The completion's id. */
  id: z.uuid(),
  taskId: z.uuid(),
  title: z.string(),
  done: z.literal(true),
  isRoutine: z.literal(true),
  completedAt: Timestamp,
  completedBy: z.uuid().nullable(),
  /** The due date that was completed. */
  dueDate: IsoDate.nullable(),
  /** The routine's home. */
  home: Home,
  links: Links,
});
export type AgendaRoutineCompletion = z.infer<typeof AgendaRoutineCompletion>;

/**
 * An event occurrence covering the day (the calendar's `Occurrence` fields, `id` = the event id).
 * `startsAt` / `endsAt` are the whole occurrence's instants; a multi-day occurrence (it covers more
 * than one local day in `tz`; all-day: `endDate` after `startDate`) is listed on each covered day with
 * `dayIndex` (1-based) and `dayCount` (the client shows the start only on day 1, the end only on the
 * last day); a single-day one has `dayIndex` = `dayCount` = 1. `ended`: Today only, it ended at or
 * before the current instant.
 */
export const AgendaEvent = z.object({
  kind: z.literal('event'),
  id: z.uuid(),
  key: z.string(),
  title: z.string(),
  startsAt: Timestamp,
  endsAt: Timestamp,
  allDay: z.boolean(),
  startDate: IsoDate.optional(),
  endDate: IsoDate.optional(),
  timezone: z.string(),
  recurring: z.boolean(),
  modified: z.boolean(),
  location: z.string().nullable(),
  ended: z.boolean(),
  dayIndex: z.number().int().min(1),
  dayCount: z.number().int().min(1),
  home: Home,
  links: Links,
});
export type AgendaEvent = z.infer<typeof AgendaEvent>;

/** A project's deadline; `links` are the project's active areas. */
export const AgendaDeadline = z.object({
  kind: z.literal('project_deadline'),
  id: z.uuid(),
  title: z.string(),
  deadline: IsoDate,
  status: ProjectStatus,
  links: Links,
});
export type AgendaDeadline = z.infer<typeof AgendaDeadline>;

export const AgendaItem = z.discriminatedUnion('kind', [
  AgendaTask,
  AgendaRoutineCompletion,
  AgendaEvent,
  AgendaDeadline,
]);
export type AgendaItem = z.infer<typeof AgendaItem>;

/**
 * The Agenda (one response, no pagination):
 * - `now`: single-day timed occurrences in progress (`startsAt <= now < endsAt`);
 * - `overdue`: open tasks due before today and deadlines before today of active projects, oldest
 *   first (date, deadlines before tasks, id), at most 50; `overdueTotal` all of them;
 * - `today`: occurrences covering today, project deadlines of today (both statuses), tasks due today
 *   or completed today, routine completions of today; ordered: all-day and multi-day occurrences (by
 *   start) and deadlines (by title), then one chronological sequence of timed occurrences (start), done
 *   tasks and routine completions (completion time), then open tasks (due date, title); at most 200
 *   (`truncated.today`);
 * - `tomorrow`: the same for tomorrow without completions; at most 200 (`truncated.tomorrow`).
 */
export const AgendaResponse = z.object({
  now: z.array(AgendaEvent),
  overdue: z
    .array(z.discriminatedUnion('kind', [AgendaTask, AgendaDeadline]))
    .max(AGENDA_OVERDUE_MAX),
  overdueTotal: z.number().int().min(0),
  today: z.array(AgendaItem).max(AGENDA_DAY_MAX),
  tomorrow: z.array(AgendaItem).max(AGENDA_DAY_MAX),
  truncated: z.object({ today: z.boolean(), tomorrow: z.boolean() }),
});
export type AgendaResponse = z.infer<typeof AgendaResponse>;
