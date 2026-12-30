import {
  CalendarEvent,
  CalendarResponse,
  ItemLinksResponse,
  OccurrenceDeleteResult,
  OccurrenceResult,
  Task,
  type Occurrence,
} from '@organizer/shared';
import { splitSeries } from '@organizer/rules';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { deviceTimeZone } from '../lib/dates.ts';
import { markPending } from '../lib/optimistic.ts';
import {
  addDays,
  convertLocal,
  daysBetween,
  minutesBetween,
  addMinutes,
  toInstant,
  toLocal,
} from '../lib/time.ts';
import { showToast, showUpdateFailed } from '../lib/toast.ts';
import { useUserName } from '../components/ContainerDialogs.tsx';
import { RuleShiftRefused, shiftRule } from '../lib/rule-shift.ts';
import { useApi } from './context.tsx';
import { conflictOf } from './para.ts';
import { entityKey, listKey } from './keys.ts';
import { pageLinksFilter, refreshTask, type Owner } from './task.ts';
import type { ApiClient } from '@organizer/shared';

// Events (plan section 5, step 5; EV-01…EV-11): the event, its links, create, the calendar range and
// the moves of the Calendar (drag, keyboard) with their recurring scope.

/** The id of an empty event panel (no event exists yet). */
export const NEW_EVENT = 'new';

/** The three scopes of a change to one occurrence of a recurring event (EV-06). */
export type OccurrenceScope = 'this' | 'following' | 'all';

/** `GET /api/events/:id`. */
export function useEvent(id: string) {
  const api = useApi();
  return useQuery({
    queryKey: entityKey('event', id),
    enabled: id !== '' && id !== NEW_EVENT,
    queryFn: () => api.request('GET', `/api/events/${id}`, { schema: CalendarEvent }),
  });
}

export const eventLinksKey = (id: string) => [...entityKey('event', id), 'links'] as const;

/** `GET /api/events/:id/links`: the event's home and its project and area chips. */
export function useEventLinks(id: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: eventLinksKey(id),
    enabled: enabled && id !== '' && id !== NEW_EVENT,
    queryFn: () => api.request('GET', `/api/events/${id}/links`, { schema: ItemLinksResponse }),
  });
}

/** Every query showing an event: Calendar, Agenda, the pages that link it, the event itself. */
export async function refreshEvent(qc: QueryClient, spaceId: string, id: string): Promise<void> {
  await Promise.all([
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'calendar') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'agenda') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'events') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
    qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
    qc.invalidateQueries(pageLinksFilter(spaceId)),
    ...(id ? [qc.invalidateQueries({ queryKey: entityKey('event', id) })] : []),
  ]);
}

/** The times of a new event: timed (device-local wall clock) or all-day dates (end inclusive). */
export type EventTimes =
  | { allDay: false; start: string; end: string }
  | { allDay: true; startDate: string; endDate: string };

export interface CreateEventInput {
  title: string;
  times: EventTimes;
  linkTo?: Owner[];
  /** `inbox`: the Inbox capture (ADR-037); absent: the Calendar. */
  home?: 'inbox';
}

/** `POST /api/events` in the device zone (no `home`: into the Calendar); an error shows the toast. */
export function useCreateEvent(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: CreateEventInput) =>
      api.request('POST', '/api/events', {
        body: {
          spaceId,
          title: v.title,
          ...(v.home ? { home: v.home } : {}),
          timezone: deviceTimeZone(),
          ...(v.times.allDay
            ? { allDay: true, startDate: v.times.startDate, endDate: v.times.endDate }
            : { startLocal: v.times.start, endLocal: v.times.end }),
          ...(v.linkTo && v.linkTo.length > 0 ? { linkTo: v.linkTo } : {}),
        },
        schema: CalendarEvent,
      }),
    onError: () => showUpdateFailed(),
    onSuccess: (e) => qc.setQueryData(entityKey('event', e.id), e),
    onSettled: (e) => refreshEvent(qc, spaceId, e?.id ?? ''),
  });
}

/** The calendar range query string (device zone). */
export function calendarQuery(from: string, to: string, tz = deviceTimeZone()): string {
  return new URLSearchParams({ from, to, tz }).toString();
}

/** `GET /api/spaces/:id/calendar?from&to&tz` (`to` exclusive). */
export function useCalendar(spaceId: string, from: string, to: string) {
  const api = useApi();
  const tz = deviceTimeZone();
  return useQuery({
    queryKey: [...listKey(spaceId, 'calendar'), from, to, tz],
    enabled: spaceId !== '',
    queryFn: () =>
      api.request('GET', `/api/spaces/${spaceId}/calendar?${calendarQuery(from, to, tz)}`, {
        schema: CalendarResponse,
      }),
    placeholderData: (prev) => prev,
  });
}

/** Rewrites one occurrence in every cached calendar range of the space. */
function updateOccurrence(
  qc: QueryClient,
  spaceId: string,
  match: (o: Occurrence) => boolean,
  change: Partial<Occurrence>,
) {
  qc.setQueriesData<CalendarResponse>({ queryKey: listKey(spaceId, 'calendar') }, (old) =>
    old ? { ...old, events: old.events.map((o) => (match(o) ? { ...o, ...change } : o)) } : old,
  );
}

/**
 * Draws an occurrence at saved panel times in every cached calendar range (until the refetch), so
 * the Calendar never shows the old times between a panel save and the refreshed list (2026-12-30).
 * `key` null: every occurrence of a single event.
 */
export function placeOccurrence(
  qc: QueryClient,
  spaceId: string,
  eventId: string,
  key: string | null,
  t: EventTimes,
) {
  updateOccurrence(
    qc,
    spaceId,
    (o) => o.eventId === eventId && (key === null || o.key === key),
    placement(t),
  );
}

/** The occurrence fields that draw device-local panel times. */
function placement(t: EventTimes): Partial<Occurrence> {
  if (t.allDay)
    return {
      allDay: true,
      startDate: t.startDate,
      endDate: t.endDate,
      startsAt: `${t.startDate}T00:00:00.000Z`,
      endsAt: `${addDays(t.endDate, 1)}T00:00:00.000Z`,
    };
  const device = deviceTimeZone();
  return {
    allDay: false,
    startsAt: toInstant(t.start, device).toISOString(),
    endsAt: toInstant(t.end, device).toISOString(),
  };
}

const dayOfTimes = (t: EventTimes) => (t.allDay ? t.startDate : t.start.slice(0, 10));

/** Times moved by whole days (timed: floating wall clock). */
function shiftTimes(t: EventTimes, days: number): EventTimes {
  if (days === 0) return t;
  return t.allDay
    ? { allDay: true, startDate: addDays(t.startDate, days), endDate: addDays(t.endDate, days) }
    : {
        allDay: false,
        start: addMinutes(t.start, days * 1440),
        end: addMinutes(t.end, days * 1440),
      };
}

/**
 * The panel's time change of a recurring event drawn at once (2026-12-30, decision 8) in every
 * cached calendar range: "Only this event" the opened occurrence, "This and following" it and the
 * later ones, "All events" every occurrence of the event. Each occurrence gets the new times moved by
 * its own day offset from the opened one. Returns the rollback (the ranges as they were).
 */
export function moveOccurrences(
  qc: QueryClient,
  spaceId: string,
  eventId: string,
  key: string,
  scope: OccurrenceScope,
  from: EventTimes,
  to: EventTimes,
): () => void {
  const filter = { queryKey: listKey(spaceId, 'calendar') };
  const snapshot = qc.getQueriesData<CalendarResponse>(filter);
  const device = deviceTimeZone();
  const fromDay = dayOfTimes(from);
  const match = (o: Occurrence) =>
    o.eventId === eventId &&
    (scope === 'all' || (scope === 'following' ? o.key >= key : o.key === key));
  qc.setQueriesData<CalendarResponse>(filter, (old) =>
    old
      ? {
          ...old,
          events: old.events.map((o) => {
            if (!match(o)) return o;
            const day = o.allDay ? (o.startDate ?? '') : toLocal(o.startsAt, device).slice(0, 10);
            const offset = o.key === key || !day ? 0 : daysBetween(fromDay, day);
            return { ...o, ...placement(shiftTimes(to, offset)) };
          }),
        }
      : old,
  );
  return () => {
    for (const [k, data] of snapshot) qc.setQueryData(k, data);
  };
}

/** A move of one occurrence: the new device-local times (timed) or dates (all-day). */
export type MoveTarget =
  | { allDay: false; start: string; end: string }
  | { allDay: true; startDate: string; endDate: string };

export interface MoveInput {
  occurrence: Occurrence;
  /** The occurrence's current device-local times (timed) before the move. */
  from: MoveTarget;
  to: MoveTarget;
  /** Recurring events only. */
  scope?: OccurrenceScope;
}

type TimeFields = { startLocal: string; endLocal: string } | { startDate: string; endDate: string };

/** The body fields of `target` in the event's zone. */
function fieldsOf(target: MoveTarget, zone: string): TimeFields {
  const device = deviceTimeZone();
  return target.allDay
    ? { startDate: target.startDate, endDate: target.endDate }
    : {
        startLocal: convertLocal(target.start, device, zone),
        endLocal: convertLocal(target.end, device, zone),
      };
}

/** A move target in the event's zone (timed: local date-times there; all-day: the same dates). */
function inZone(target: MoveTarget, zone: string): MoveTarget {
  if (target.allDay) return target;
  const device = deviceTimeZone();
  return {
    allDay: false,
    start: convertLocal(target.start, device, zone),
    end: convertLocal(target.end, device, zone),
  };
}

const startDay = (t: MoveTarget) => (t.allDay ? t.startDate : t.start.slice(0, 10));

/** The series fields shifted by the occurrence's move (scope "All events"; event zone). */
function shiftedSeries(event: CalendarEvent, from: MoveTarget, to: MoveTarget): TimeFields {
  if (from.allDay && to.allDay && event.startDate && event.endDate) {
    const ds = daysBetween(from.startDate, to.startDate);
    const de = daysBetween(from.endDate, to.endDate);
    return { startDate: addDays(event.startDate, ds), endDate: addDays(event.endDate, de) };
  }
  if (!from.allDay && !to.allDay && event.startLocal && event.endLocal) {
    const f = inZone(from, event.timezone) as { start: string; end: string };
    const t = inZone(to, event.timezone) as { start: string; end: string };
    return {
      startLocal: addMinutes(event.startLocal, minutesBetween(f.start, t.start)),
      endLocal: addMinutes(event.endLocal, minutesBetween(f.end, t.end)),
    };
  }
  return fieldsOf(to, event.timezone);
}

function seriesFields(event: CalendarEvent): TimeFields {
  return event.allDay
    ? { startDate: event.startDate ?? '', endDate: event.endDate ?? '' }
    : { startLocal: event.startLocal ?? '', endLocal: event.endLocal ?? '' };
}

/**
 * The stored times of one occurrence (event zone): a single event's own times, else the occurrence's
 * override or its original times (`key` + the series' length).
 */
export function occurrenceTimes(event: CalendarEvent, key: string): MoveTarget {
  if (event.allDay) {
    const start = event.startDate ?? '';
    const end = event.endDate ?? '';
    if (!event.rrule) return { allDay: true, startDate: start, endDate: end };
    const f = event.exceptions[key];
    const fields = f && 'fields' in f ? f.fields : {};
    const startDate = fields.startDate ?? key;
    return {
      allDay: true,
      startDate,
      endDate: fields.endDate ?? addDays(startDate, daysBetween(start, end)),
    };
  }
  const start = event.startLocal ?? '';
  const end = event.endLocal ?? '';
  if (!event.rrule) return { allDay: false, start, end };
  const f = event.exceptions[key];
  const fields = f && 'fields' in f ? f.fields : {};
  const s = fields.startLocal ?? key;
  return {
    allDay: false,
    start: s,
    // a start-only override keeps the series' length from its own start
    end: fields.endLocal ?? addMinutes(s, minutesBetween(start, end)),
  };
}

/**
 * The PATCH fields of a change of one occurrence's times from `from` to `to` (both device-local):
 * scope "All events" shifts the series by the same difference (event zone), the others send the new
 * times; for "All events" and "This and following" a move to another day rewrites the rule's weekday
 * or day of the month (`rrule`, the split's remaining COUNT first; throws `RuleShiftRefused`). A
 * switch between timed and all-day adds `allDay` (not allowed with "Only this event").
 */
export function scopedTimeFields(
  event: CalendarEvent,
  key: string,
  scope: OccurrenceScope | undefined,
  fromDevice: MoveTarget,
  toDevice: MoveTarget,
): TimeFields & { rrule?: string; allDay?: boolean } {
  const zone = event.timezone;
  const from = inZone(fromDevice, zone);
  const to = inZone(toDevice, zone);
  let fields: TimeFields & { rrule?: string; allDay?: boolean } =
    scope === 'all' ? shiftedSeries(event, fromDevice, toDevice) : fieldsOf(toDevice, zone);
  if (from.allDay !== to.allDay) fields = { ...fields, allDay: to.allDay };
  if (event.rrule && from.allDay === to.allDay && (scope === 'all' || scope === 'following')) {
    // a split's new series counts only the remaining occurrences of a COUNT rule
    const base =
      scope === 'following' && /(^|;)COUNT=/.test(event.rrule)
        ? (splitSeries(event, key).tail.rrule ?? event.rrule)
        : event.rrule;
    const rule = shiftRule(base, startDay(from), startDay(to));
    if (rule) fields = { ...fields, rrule: rule };
  }
  return fields;
}

/** The first occurrence's key of a recurring event (its own start, event zone). */
export function firstOccurrenceKey(event: CalendarEvent): string {
  return (event.allDay ? event.startDate : event.startLocal) ?? '';
}

/** One occurrence's times as the device shows them (timed: converted from the event's zone). */
export function occurrenceDeviceTimes(
  event: CalendarEvent,
  key: string,
  zone = deviceTimeZone(),
): EventTimes {
  const t = occurrenceTimes(event, key);
  if (t.allDay) return t;
  return {
    allDay: false,
    start: convertLocal(t.start, event.timezone, zone),
    end: convertLocal(t.end, event.timezone, zone),
  };
}

/** `PATCH /api/events/:id/occurrences/:key` with a scope (any field of that scope's body). */
export function patchOccurrence(
  api: ApiClient,
  event: CalendarEvent,
  key: string,
  scope: OccurrenceScope,
  fields: Record<string, unknown>,
  baseVersion = event.version,
) {
  return api.request('PATCH', `/api/events/${event.id}/occurrences/${encodeURIComponent(key)}`, {
    body: { baseVersion, scope, ...fields },
    schema: OccurrenceResult,
  });
}

/** `DELETE /api/events/:id/occurrences/:key?scope=&baseVersion=` (`event` null: trashed). */
export function deleteOccurrence(
  api: ApiClient,
  event: CalendarEvent,
  key: string,
  scope: OccurrenceScope,
) {
  const q = new URLSearchParams({ scope, baseVersion: String(event.version) });
  return api.request(
    'DELETE',
    `/api/events/${event.id}/occurrences/${encodeURIComponent(key)}?${q}`,
    { schema: OccurrenceDeleteResult },
  );
}

/**
 * Undo of a change made at version `before` (now `after`): the previous version restored as a new
 * one (`POST …/revisions/:before/restore`, exceptions included).
 */
export function restoreEventVersion(api: ApiClient, id: string, before: number, after: number) {
  return api.request('POST', `/api/events/${id}/revisions/${before}/restore`, {
    body: { baseVersion: after },
    schema: CalendarEvent,
  });
}

/** The toast of an Undo refused because someone changed the event after this user's change. */
export const cantUndoText = (name: string) => `Changed by ${name} since — can’t undo`;

/**
 * Undo of this user's change that took the event from version `before` to `after`: the event is read
 * first; if its version is no longer `after` (someone changed it since) nothing is restored and the
 * toast says who ("Changed by <name> since — can't undo"); else the previous version is restored with
 * `baseVersion: after` (a 409 there, a change that raced the check, gets the same toast). Resolves
 * with the restored event, or null when nothing was restored.
 */
export async function undoEventChange(
  api: ApiClient,
  id: string,
  before: number,
  after: number,
  nameOf: (userId: string | null) => string,
): Promise<CalendarEvent | null> {
  try {
    const current = await api.request('GET', `/api/events/${id}`, { schema: CalendarEvent });
    if (current.version !== after) {
      showToast(cantUndoText(nameOf(current.updatedBy)), { tone: 'error' });
      return null;
    }
    return await restoreEventVersion(api, id, before, after);
  } catch (err) {
    const c = conflictOf(err, CalendarEvent);
    if (c) showToast(cantUndoText(nameOf(c.current.updatedBy)), { tone: 'error' });
    else showUpdateFailed();
    return null;
  }
}

const sameTarget = (a: MoveTarget, b: MoveTarget) =>
  a.allDay && b.allDay
    ? a.startDate === b.startDate && a.endDate === b.endDate
    : !a.allDay && !b.allDay && a.start === b.start && a.end === b.end;

/** The occurrence changed since the Calendar showed it (EV-11 c5): nothing is sent. */
export class MoveConflict extends Error {
  constructor(readonly current: CalendarEvent) {
    super('conflict');
  }
}

async function patchEvent(
  api: ApiClient,
  event: CalendarEvent,
  key: string,
  scope: OccurrenceScope | undefined,
  fields: TimeFields & { rrule?: string },
): Promise<CalendarEvent> {
  if (!event.rrule || scope === undefined)
    return api.request('PATCH', `/api/events/${event.id}`, {
      body: { baseVersion: event.version, ...fields },
      schema: CalendarEvent,
    });
  const r = await api.request(
    'PATCH',
    `/api/events/${event.id}/occurrences/${encodeURIComponent(key)}`,
    { body: { baseVersion: event.version, scope, ...fields }, schema: OccurrenceResult },
  );
  return r.event;
}

/** Moves of one event run one after another (each reads the version the previous one produced). */
const moveChains = new Map<string, Promise<unknown>>();
function serialised<T>(id: string, job: () => Promise<T>): Promise<T> {
  const prev = moveChains.get(id) ?? Promise.resolve();
  const p = prev.then(job, job);
  const tail = p.catch(() => undefined);
  moveChains.set(id, tail);
  void tail.then(() => {
    if (moveChains.get(id) === tail) moveChains.delete(id);
  });
  return p;
}

/**
 * The Calendar's move and resize of one occurrence (drag or keyboard): shown at once in the cached
 * ranges, then (moves of one event one after another) the event is read, its stored times compared
 * with what was shown (changed meanwhile: rolled back with the conflict toast, nothing sent) and
 * patched: a single event `PATCH /api/events/:id`; a recurring one `PATCH …/occurrences/:key` with
 * the chosen scope ("All events" shifts the series by the same difference in the event's zone; for
 * "All events" and "This and following" a move to another day rewrites the rule's weekday or day of
 * the month, `rrule` in the same body). Errors roll back with the toast; success shows "Event moved"
 * with Undo (not for "This and following", which splits the series).
 */
export function useMoveOccurrence(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  const nameOf = useUserName(spaceId);
  return useMutation({
    mutationFn: (v: MoveInput) =>
      serialised(v.occurrence.eventId, async () => {
        const id = v.occurrence.eventId;
        const event = await qc.fetchQuery({
          queryKey: entityKey('event', id),
          queryFn: () => api.request('GET', `/api/events/${id}`, { schema: CalendarEvent }),
          staleTime: 0,
        });
        const zone = event.timezone;
        const from = inZone(v.from, zone);
        if (!sameTarget(occurrenceTimes(event, v.occurrence.key), from))
          throw new MoveConflict(event);
        const recurring = event.rrule !== null;
        const scope = recurring ? v.scope : undefined;
        const fields = scopedTimeFields(event, v.occurrence.key, scope, v.from, v.to);
        const saved = await patchEvent(api, event, v.occurrence.key, scope, fields);
        return { before: event, saved };
      }),
    onMutate: async (v) => {
      const unmark = markPending('event', v.occurrence.eventId);
      await qc.cancelQueries({ queryKey: listKey(spaceId, 'calendar') });
      const snapshot = qc.getQueriesData({ queryKey: listKey(spaceId, 'calendar') });
      const device = deviceTimeZone();
      const match = (o: Occurrence) =>
        o.eventId === v.occurrence.eventId && o.key === v.occurrence.key;
      updateOccurrence(
        qc,
        spaceId,
        match,
        v.to.allDay
          ? {
              startDate: v.to.startDate,
              endDate: v.to.endDate,
              startsAt: `${v.to.startDate}T00:00:00.000Z`,
              endsAt: `${addDays(v.to.endDate, 1)}T00:00:00.000Z`,
            }
          : {
              startsAt: toInstant(v.to.start, device).toISOString(),
              endsAt: toInstant(v.to.end, device).toISOString(),
            },
      );
      return {
        unmark,
        rollback: () => {
          for (const [k, data] of snapshot) qc.setQueryData(k, data);
        },
      };
    },
    onError: (e, _v, ctx) => {
      ctx?.rollback();
      if (e instanceof MoveConflict) {
        qc.setQueryData(entityKey('event', e.current.id), e.current);
        showToast(`Updated by ${nameOf(e.current.updatedBy)} — your change was not applied`, {
          tone: 'error',
        });
        return;
      }
      if (e instanceof RuleShiftRefused) {
        showToast('Couldn’t move: the repeat rule can’t follow this day', { tone: 'error' });
        return;
      }
      const c = conflictOf(e, CalendarEvent);
      if (c)
        showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
          tone: 'error',
        });
      else showUpdateFailed();
    },
    onSuccess: ({ before, saved }, v) => {
      qc.setQueryData(entityKey('event', saved.id), saved);
      if (v.scope === 'following' && before.rrule) {
        showToast('Event moved');
        return;
      }
      const undo = () => {
        const fields: TimeFields & { rrule?: string } =
          before.rrule && v.scope === 'this'
            ? fieldsOf(v.from, before.timezone)
            : {
                ...seriesFields(before),
                ...(before.rrule && saved.rrule !== before.rrule ? { rrule: before.rrule } : {}),
              };
        // "Only this event": the occurrence keeps its key; "All events": the series PATCH (the old key
        // may no longer be an occurrence of the moved rule). Someone changed it since: no undo.
        api
          .request('GET', `/api/events/${saved.id}`, { schema: CalendarEvent })
          .then((current) => {
            if (current.version !== saved.version) {
              showToast(cantUndoText(nameOf(current.updatedBy)), { tone: 'error' });
              return null;
            }
            return patchEvent(
              api,
              current,
              v.occurrence.key,
              before.rrule && v.scope === 'this' ? 'this' : undefined,
              fields,
            );
          })
          .catch((err: unknown) => {
            const c = conflictOf(err, CalendarEvent);
            if (c) showToast(cantUndoText(nameOf(c.current.updatedBy)), { tone: 'error' });
            else showUpdateFailed();
          })
          .finally(() => void refreshEvent(qc, spaceId, saved.id));
      };
      showToast('Event moved', { action: { label: 'Undo', onClick: undo } });
    },
    onSettled: async (_r, _e, v, ctx) => {
      await refreshEvent(qc, spaceId, v.occurrence.eventId);
      ctx?.unmark();
    },
  });
}

/**
 * Dragging a task chip to another day: `PATCH { baseVersion, dueDate }`, shown at once, rolled back
 * with the toast; "Due date changed" with Undo.
 */
export function useMoveTaskDue(spaceId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { task: Task; dueDate: string }) =>
      api.request('PATCH', `/api/tasks/${v.task.id}`, {
        body: { baseVersion: v.task.version, dueDate: v.dueDate },
        schema: Task,
      }),
    onMutate: async (v) => {
      const unmark = markPending('task', v.task.id);
      await qc.cancelQueries({ queryKey: listKey(spaceId, 'calendar') });
      const snapshot = qc.getQueriesData({ queryKey: listKey(spaceId, 'calendar') });
      qc.setQueriesData<CalendarResponse>({ queryKey: listKey(spaceId, 'calendar') }, (old) =>
        old
          ? {
              ...old,
              tasks: old.tasks.map((t) => (t.id === v.task.id ? { ...t, dueDate: v.dueDate } : t)),
            }
          : old,
      );
      return {
        unmark,
        rollback: () => {
          for (const [k, data] of snapshot) qc.setQueryData(k, data);
        },
      };
    },
    onError: (_e, _v, ctx) => {
      ctx?.rollback();
      showUpdateFailed();
    },
    onSuccess: (saved, v) => {
      qc.setQueryData(entityKey('task', saved.id), saved);
      showToast('Due date changed', {
        action: {
          label: 'Undo',
          onClick: () => {
            api
              .request('PATCH', `/api/tasks/${saved.id}`, {
                body: { baseVersion: saved.version, dueDate: v.task.dueDate },
                schema: Task,
              })
              .catch(() => showUpdateFailed())
              .finally(() => void refreshTask(qc, spaceId, saved.id));
          },
        },
      });
    },
    onSettled: async (_r, _e, v, ctx) => {
      await refreshTask(qc, spaceId, v.task.id);
      ctx?.unmark();
    },
  });
}
