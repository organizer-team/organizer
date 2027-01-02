import type {
  CreateCalendarBody,
  PatchCalendarBody,
  PatchCalendarSettingsBody,
  PatchOccurrenceBody,
  QueryParams,
  RegistryEntity,
} from '@organizer/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useApi } from './context.tsx';
import {
  activityKey,
  agendaKey,
  calendarRangeKey,
  calendarsKey,
  entitiesKey,
  entityKey,
  entityMutationKey,
  entityRevisionsKey,
} from './keys.ts';

/** `GET /api/spaces/:spaceId/calendars`. */
export function useCalendars(spaceId: string, options?: { enabled?: boolean }) {
  const api = useApi();
  return useQuery({
    queryKey: calendarsKey(spaceId),
    queryFn: () => api.listCalendars(spaceId),
    enabled: options?.enabled ?? Boolean(spaceId),
  });
}

/** `POST /api/spaces/:spaceId/calendars`. */
export function useCreateCalendar(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateCalendarBody) => api.createCalendar(spaceId, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarsKey(spaceId) });
      void qc.invalidateQueries({ queryKey: calendarRangeKey(spaceId) });
    },
  });
}

/** `PATCH /api/calendars/:id`. */
export function useUpdateCalendar(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatchCalendarBody }) =>
      api.patchCalendar(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarsKey(spaceId) });
      void qc.invalidateQueries({ queryKey: calendarRangeKey(spaceId) });
      void qc.invalidateQueries({ queryKey: agendaKey(spaceId) });
    },
  });
}

/** `DELETE /api/calendars/:id`. */
export function useDeleteCalendar(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteCalendar(id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarsKey(spaceId) });
      void qc.invalidateQueries({ queryKey: calendarRangeKey(spaceId) });
      void qc.invalidateQueries({ queryKey: agendaKey(spaceId) });
    },
  });
}

/** `PATCH /api/calendars/:id/settings` (upsert per-user calendar visibility/color). */
export function useUpdateCalendarSettings(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: PatchCalendarSettingsBody }) =>
      api.patchCalendarSettings(id, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarsKey(spaceId) });
      void qc.invalidateQueries({ queryKey: calendarRangeKey(spaceId) });
    },
  });
}

/** `GET /api/spaces/:spaceId/calendar` (events, tasks, project deadlines in a date range). */
export function useCalendarRange(
  spaceId: string,
  query: QueryParams,
  options?: { enabled?: boolean },
) {
  const api = useApi();
  return useQuery({
    queryKey: calendarRangeKey(spaceId, query),
    queryFn: () => api.getCalendar(spaceId, query),
    enabled: (options?.enabled ?? true) && Boolean(spaceId && query.from && query.to && query.tz),
  });
}

/** `GET /api/spaces/:spaceId/agenda`. */
export function useAgenda(spaceId: string, query: QueryParams, options?: { enabled?: boolean }) {
  const api = useApi();
  return useQuery({
    queryKey: agendaKey(spaceId, query),
    queryFn: () => api.getAgenda(spaceId, query),
    enabled: (options?.enabled ?? true) && Boolean(spaceId && query.tz),
  });
}

/** `PATCH /api/entities/:id/occurrences/:key` (recurring event occurrence edit). */
export function usePatchOccurrence(entityId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationKey: entityMutationKey(entityId),
    mutationFn: ({ key, body }: { key: string; body: PatchOccurrenceBody }) =>
      api.patchOccurrence(entityId, key, body),
    onSuccess: (entity) => {
      qc.setQueryData<RegistryEntity>(entityKey(entity.id), entity);
      void qc.invalidateQueries({ queryKey: entityRevisionsKey(entity.id) });
      void qc.invalidateQueries({ queryKey: entitiesKey(entity.spaceId) });
      void qc.invalidateQueries({ queryKey: calendarRangeKey(entity.spaceId) });
      void qc.invalidateQueries({ queryKey: agendaKey(entity.spaceId) });
      void qc.invalidateQueries({ queryKey: activityKey(entity.spaceId) });
    },
  });
}
