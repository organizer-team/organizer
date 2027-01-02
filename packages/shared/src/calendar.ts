import { z } from 'zod';
import {
  BaseVersion,
  IsoDate,
  LocalDateTime,
  ParaRole,
  Position,
  ProjectStatus,
  TimeZone,
  Timestamp,
} from './content.js';
import { TaskInstance } from './tasks.js';

// Calendars, user settings, calendar view, and recurring occurrence edits (Stage 2a).

export const Calendar = z.object({
  id: z.uuid(),
  spaceId: z.uuid(),
  name: z.string(),
  color: z.string(),
  timezone: z.string(),
  isDefault: z.boolean(),
  position: z.string(),
  createdAt: Timestamp,
  createdBy: z.uuid().nullable(),
  updatedAt: Timestamp,
  updatedBy: z.uuid().nullable(),
  deletedAt: Timestamp.nullable(),
  deletedBy: z.uuid().nullable(),
  isVisible: z.boolean().optional(),
  colorOverride: z.string().nullable().optional(),
});
export type Calendar = z.infer<typeof Calendar>;

export const CalendarUserSettings = z.object({
  calendarId: z.uuid(),
  userId: z.uuid(),
  isVisible: z.boolean(),
  colorOverride: z.string().nullable(),
  updatedAt: Timestamp,
});
export type CalendarUserSettings = z.infer<typeof CalendarUserSettings>;

export const CalendarsResponse = z.object({
  calendars: z.array(Calendar),
});
export type CalendarsResponse = z.infer<typeof CalendarsResponse>;

export const CreateCalendarBody = z.strictObject({
  name: z.string().trim().min(1).max(100),
  color: z.string().min(1).max(32).optional(),
  timezone: TimeZone.optional(),
  isDefault: z.boolean().optional(),
  position: Position.optional(),
});
export type CreateCalendarBody = z.infer<typeof CreateCalendarBody>;

export const PatchCalendarBody = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
  color: z.string().min(1).max(32).optional(),
  timezone: TimeZone.optional(),
  isDefault: z.boolean().optional(),
  position: Position.optional(),
});
export type PatchCalendarBody = z.infer<typeof PatchCalendarBody>;

export const PatchCalendarSettingsBody = z.strictObject({
  isVisible: z.boolean().optional(),
  colorOverride: z.string().min(1).max(32).nullable().optional(),
});
export type PatchCalendarSettingsBody = z.infer<typeof PatchCalendarSettingsBody>;

// ── Calendar View (`GET /api/spaces/:spaceId/calendar`) ──────────────────────

export const CalendarType = z.enum(['events', 'tasks', 'projects']);
export type CalendarType = z.infer<typeof CalendarType>;

export const MAX_CALENDAR_DAYS = 366;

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
    calendarIds: z
      .string()
      .max(2000)
      .transform((v) => v.split(','))
      .pipe(z.array(z.uuid()).min(1).max(50))
      .optional(),
  })
  .refine((q) => q.to > q.from);
export type CalendarQuery = z.infer<typeof CalendarQuery>;

export const Occurrence = z.object({
  entityId: z.uuid(),
  calendarId: z.uuid(),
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
  paraRole: ParaRole,
});
export type Occurrence = z.infer<typeof Occurrence>;

export const CalendarTaskItem = TaskInstance.extend({
  title: z.string(),
  paraRole: ParaRole,
});
export type CalendarTaskItem = z.infer<typeof CalendarTaskItem>;

export const ProjectDeadline = z.object({
  id: z.uuid(),
  title: z.string(),
  deadline: IsoDate,
  projectStatus: ProjectStatus,
});
export type ProjectDeadline = z.infer<typeof ProjectDeadline>;

export const CalendarResponse = z.object({
  events: z.array(Occurrence),
  tasks: z.array(CalendarTaskItem),
  projects: z.array(ProjectDeadline),
});
export type CalendarResponse = z.infer<typeof CalendarResponse>;

// ── Occurrence edits (`PATCH /api/entities/:id/occurrences/:key`) ────────────

export const OccurrenceScope = z.enum(['only_this', 'this_and_following', 'all']);
export type OccurrenceScope = z.infer<typeof OccurrenceScope>;

export const PatchOccurrenceBody = z.strictObject({
  baseVersion: BaseVersion,
  scope: OccurrenceScope,
  title: z.string().trim().min(1).max(300).optional(),
  allDay: z.boolean().optional(),
  startLocal: LocalDateTime.nullable().optional(),
  endLocal: LocalDateTime.nullable().optional(),
  startDate: IsoDate.nullable().optional(),
  endDate: IsoDate.nullable().optional(),
  timezone: TimeZone.optional(),
  location: z.string().max(200).nullable().optional(),
  cancelled: z.boolean().optional(),
});
export type PatchOccurrenceBody = z.infer<typeof PatchOccurrenceBody>;
