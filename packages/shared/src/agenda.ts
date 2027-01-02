import { z } from 'zod';
import { IsoDate, ParaRole, ProjectStatus, TimeZone, Timestamp } from './content.js';
import { TaskStatus } from './tasks.js';

// Agenda API (`GET /api/spaces/:spaceId/agenda`) for unified `registry` schema (Stage 2a).

export const AGENDA_OVERDUE_MAX = 50;
export const AGENDA_DAY_MAX = 200;

export const AgendaType = z.enum(['tasks', 'events', 'deadlines']);
export type AgendaType = z.infer<typeof AgendaType>;

const Flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const commaList = z
  .string()
  .max(4000)
  .transform((v) => v.split(','));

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

export const AgendaLink = z.object({
  id: z.uuid(),
  title: z.string(),
  paraRole: ParaRole,
});
export type AgendaLink = z.infer<typeof AgendaLink>;

export const AgendaAssignee = z.object({
  id: z.uuid(),
  name: z.string(),
  avatarUrl: z.string().nullable(),
  former: z.boolean(),
});
export type AgendaAssignee = z.infer<typeof AgendaAssignee>;

export const AgendaTask = z.object({
  kind: z.literal('task'),
  entityId: z.uuid(),
  instanceId: z.uuid(),
  title: z.string(),
  status: TaskStatus,
  dueDate: IsoDate.nullable(),
  completedAt: Timestamp.nullable(),
  completedBy: z.uuid().nullable(),
  isRoutine: z.boolean(),
  assignees: z.array(AgendaAssignee),
  version: z.number().int(),
  paraRole: ParaRole,
  links: z.array(AgendaLink),
});
export type AgendaTask = z.infer<typeof AgendaTask>;

export const AgendaEvent = z.object({
  kind: z.literal('event'),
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
  dayIndex: z.number().int().min(1),
  dayCount: z.number().int().min(1),
  ended: z.boolean().optional(),
  paraRole: ParaRole,
  links: z.array(AgendaLink),
});
export type AgendaEvent = z.infer<typeof AgendaEvent>;

export const AgendaDeadline = z.object({
  kind: z.literal('deadline'),
  entityId: z.uuid(),
  title: z.string(),
  deadline: IsoDate,
  projectStatus: ProjectStatus,
  links: z.array(AgendaLink),
});
export type AgendaDeadline = z.infer<typeof AgendaDeadline>;

export const AgendaItem = z.discriminatedUnion('kind', [AgendaTask, AgendaEvent, AgendaDeadline]);
export type AgendaItem = z.infer<typeof AgendaItem>;

export const AgendaResponse = z.object({
  todayDate: IsoDate,
  tomorrowDate: IsoDate,
  overdue: z.array(z.discriminatedUnion('kind', [AgendaTask, AgendaDeadline])),
  overdueTotal: z.number().int().min(0),
  today: z.array(AgendaItem),
  tomorrow: z.array(AgendaItem),
  truncated: z.object({
    today: z.boolean(),
    tomorrow: z.boolean(),
  }),
});
export type AgendaResponse = z.infer<typeof AgendaResponse>;
