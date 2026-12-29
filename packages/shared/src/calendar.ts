import { z } from 'zod';
import { ItemHome, Task, TimeZone } from './content.js';
import { IsoDate, ProjectStatus } from './para.js';

// Calendar API (para-model i.5, f.5; D28, EV-07): `GET /api/spaces/:id/calendar`.

const Timestamp = z.iso.datetime({ offset: true });

/** The entry types of the calendar (EV-07 c4). */
export const CalendarType = z.enum(['events', 'tasks', 'projects']);
export type CalendarType = z.infer<typeof CalendarType>;

/** Longest calendar range: `to - from` at most 366 days (else 422 `range_too_large`, checked by the API). */
export const MAX_CALENDAR_DAYS = 366;

/**
 * `?from&to&tz&types`: `from`, `to` dates (`to` after `from`, else 400), `tz` an IANA zone (unknown 400);
 * the instants are `[from 00:00, to 00:00)` in `tz`. `types`: a comma list of `events`, `tasks`,
 * `projects` (default all three; a type left out answers an empty array).
 */
export const CalendarQuery = z
  .object({
    from: IsoDate,
    to: IsoDate,
    tz: TimeZone,
    types: z
      .string()
      .max(100)
      .transform((v) => v.split(','))
      .pipe(z.array(CalendarType).min(1).max(3))
      .optional(),
  })
  .refine((q) => q.to > q.from);
export type CalendarQuery = z.infer<typeof CalendarQuery>;

/**
 * One occurrence of an event in the range (f.5). `key`: its original local start (`YYYY-MM-DDTHH:mm`,
 * or the date for all-day events; the key of "only this event" edits, f.3). Timed: `startsAt` / `endsAt`
 * are the instants (the event's wall clock in its `timezone`); all-day: `startDate` / `endDate` (end
 * inclusive, the same for every viewer) and the instants are those dates at 00:00 UTC (`endsAt` the day
 * after `endDate`). `recurring`: the event has a rule; `modified`: the occurrence has its own changes
 * (an override, f.3; `title` is then the overridden one and the instants the moved ones; `key` stays
 * the original start). `location`: the series' location.
 */
export const Occurrence = z.object({
  eventId: z.uuid(),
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
  /** The event's location (plain text, at most 200 characters) or null. */
  location: z.string().nullable(),
  /** The event's home: `inbox` for a configured, unsent event (the "In Inbox" marker, PR 13). */
  home: ItemHome,
});
export type Occurrence = z.infer<typeof Occurrence>;

/** A project with a deadline in the range (either status; EV-07 c6: overdue active ones are shown red). */
export const ProjectDeadline = z.object({
  id: z.uuid(),
  title: z.string(),
  deadline: IsoDate,
  status: ProjectStatus,
});
export type ProjectDeadline = z.infer<typeof ProjectDeadline>;

/**
 * The calendar: event occurrences (by `startsAt`, `eventId`, `key`), tasks with a due date in the range
 * including done ones (by due date, id), project deadlines in the range (by deadline, id). Not paginated
 * (bounded by the expansion limits: 1000 occurrences per series, 5000 per request, else 422
 * `range_too_large`). Every key is always present.
 */
export const CalendarResponse = z.object({
  events: z.array(Occurrence),
  tasks: z.array(Task),
  projects: z.array(ProjectDeadline),
});
export type CalendarResponse = z.infer<typeof CalendarResponse>;
