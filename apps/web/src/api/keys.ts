import type { QueryParams } from '@organizer/shared';

/**
 * TanStack Query keys for the unified `registry` data model.
 * Space-scoped queries start with `['space', spaceId, <resource>]` so live updates can invalidate
 * a whole family; entity-scoped queries start with `['entity', entityId]`.
 */

export const spaceKey = (spaceId: string) => ['space', spaceId] as const;

export const entitiesKey = (spaceId: string, query?: QueryParams) =>
  query
    ? (['space', spaceId, 'entities', query] as const)
    : (['space', spaceId, 'entities'] as const);

export const entityKey = (id: string) => ['entity', id] as const;

export const entityRevisionsKey = (id: string, query?: QueryParams) =>
  query ? (['entity', id, 'revisions', query] as const) : (['entity', id, 'revisions'] as const);

export const entityRevisionContentKey = (id: string, version: number) =>
  ['entity', id, 'revisions', version, 'content'] as const;

/** Mutation key for a change to one entity: live events for it are skipped while pending. */
export const entityMutationKey = (id: string) => ['entity-mutation', id] as const;

export const calendarsKey = (spaceId: string) => ['space', spaceId, 'calendars'] as const;

export const calendarRangeKey = (spaceId: string, query?: QueryParams) =>
  query
    ? (['space', spaceId, 'calendarRange', query] as const)
    : (['space', spaceId, 'calendarRange'] as const);

export const agendaKey = (spaceId: string, query?: QueryParams) =>
  query ? (['space', spaceId, 'agenda', query] as const) : (['space', spaceId, 'agenda'] as const);

export const taskStatusesKey = (spaceId: string) => ['space', spaceId, 'taskStatuses'] as const;

export const taskInstancesKey = (spaceId: string, query?: QueryParams) =>
  query
    ? (['space', spaceId, 'taskInstances', query] as const)
    : (['space', spaceId, 'taskInstances'] as const);

export const entityTaskInstancesKey = (entityId: string, query?: QueryParams) =>
  query
    ? (['entity', entityId, 'taskInstances', query] as const)
    : (['entity', entityId, 'taskInstances'] as const);

export const taskExecutionLogsKey = (spaceId: string, query?: QueryParams) =>
  query
    ? (['space', spaceId, 'taskExecutionLogs', query] as const)
    : (['space', spaceId, 'taskExecutionLogs'] as const);

export const entityTaskExecutionLogsKey = (entityId: string, query?: QueryParams) =>
  query
    ? (['entity', entityId, 'taskExecutionLogs', query] as const)
    : (['entity', entityId, 'taskExecutionLogs'] as const);

export const taskTimeLogsKey = (entityId: string, query?: QueryParams) =>
  query
    ? (['entity', entityId, 'taskTimeLogs', query] as const)
    : (['entity', entityId, 'taskTimeLogs'] as const);

export const linksKey = (entityId: string) => ['entity', entityId, 'links'] as const;

export const activityKey = (spaceId: string, query?: QueryParams) =>
  query
    ? (['space', spaceId, 'activity', query] as const)
    : (['space', spaceId, 'activity'] as const);

export const archiveKey = (spaceId: string, query?: QueryParams) =>
  query
    ? (['space', spaceId, 'archive', query] as const)
    : (['space', spaceId, 'archive'] as const);

export const trashKey = (spaceId: string, query?: QueryParams) =>
  query ? (['space', spaceId, 'trash', query] as const) : (['space', spaceId, 'trash'] as const);

export const searchKey = (query?: QueryParams) =>
  query ? (['search', query] as const) : (['search'] as const);

export const membersKey = (spaceId: string) => ['space', spaceId, 'members'] as const;

export const invitesKey = (spaceId: string) => ['space', spaceId, 'invites'] as const;

/** Generic space-scoped list key (used by `people.ts`). */
export const listKey = (spaceId: string, list: string) => ['space', spaceId, list] as const;
