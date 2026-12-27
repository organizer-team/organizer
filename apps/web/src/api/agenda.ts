import { AgendaResponse } from '@organizer/shared';
import { useQuery } from '@tanstack/react-query';
import { deviceTimeZone } from '../lib/dates.ts';
import { useApi } from './context.tsx';
import { listKey } from './keys.ts';

// The Agenda (plan section 5, step 5; NV-13, NV-14; WAgenda.dc.html): `GET /api/spaces/:id/agenda`
// with the filters of the panel (Show, Tasks assigned to, Projects & areas, the three checkboxes).

/** The Show chips (at least one stays on). */
export interface AgendaKinds {
  tasks: boolean;
  events: boolean;
  deadlines: boolean;
}

export interface AgendaFilters {
  kinds: AgendaKinds;
  /**
   * Tasks assigned to: everyone (`null`, every box ticked) or the ticked entries: `me`, member and
   * former member ids, `unassigned` (at least one).
   */
  assignees: string[] | null;
  /** Projects & areas: all (`null`) or the picked projects and areas (ids). */
  links: string[] | null;
  showDone: boolean;
  showPast: boolean;
  showTomorrow: boolean;
}

export const defaultAgendaFilters: AgendaFilters = {
  kinds: { tasks: true, events: true, deadlines: true },
  assignees: null,
  links: null,
  showDone: true,
  showPast: true,
  showTomorrow: true,
};

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 100) : [];
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const obj = (v: unknown) =>
  (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;

/** The stored filters (a bad value gives the defaults; the old People filter is read as assignees). */
export function parseAgendaFilters(raw: unknown): AgendaFilters {
  const r = obj(raw);
  const k = obj(r.kinds);
  let kinds: AgendaKinds = {
    tasks: bool(k.tasks, true),
    events: bool(k.events, true),
    deadlines: bool(k.deadlines, true),
  };
  if (!kinds.tasks && !kinds.events && !kinds.deadlines) kinds = { ...defaultAgendaFilters.kinds };
  let assignees: string[] | null = null;
  if (Array.isArray(r.assignees)) {
    const a = ids(r.assignees);
    assignees = a.length > 0 ? a : null;
  } else if (r.people !== undefined) {
    const p = obj(r.people);
    if (p.kind === 'me') assignees = ['me'];
    else if (p.kind === 'members' && ids(p.ids).length > 0) assignees = ids(p.ids);
  }
  const links = r.links === null || r.links === undefined ? null : ids(r.links);
  return {
    kinds,
    assignees,
    links: links && links.length > 0 ? links : null,
    showDone: bool(r.showDone, true),
    showPast: bool(r.showPast, true),
    showTomorrow: bool(r.showTomorrow, true),
  };
}

/** The per-device storage key of a space's Agenda filters. */
export const agendaPrefsKey = (spaceId: string) => `organizer.agenda.${spaceId}`;

/** The request's query string (defaults are left out). */
export function agendaQuery(f: AgendaFilters, tz = deviceTimeZone()): string {
  const q = new URLSearchParams({ tz });
  const types = [
    f.kinds.tasks && 'tasks',
    f.kinds.events && 'events',
    f.kinds.deadlines && 'deadlines',
  ].filter((x): x is string => typeof x === 'string');
  if (types.length > 0 && types.length < 3) q.set('types', types.join(','));
  if (f.assignees) q.set('assignees', f.assignees.join(','));
  if (f.links) q.set('links', f.links.join(','));
  if (!f.showDone) q.set('showDone', 'false');
  if (!f.showPast) q.set('showPast', 'false');
  if (!f.showTomorrow) q.set('showTomorrow', 'false');
  return q.toString();
}

/**
 * The Agenda of the space; `today` (the device's local date) is part of the key, so the query runs
 * again when the date changes at midnight.
 */
export function useAgenda(spaceId: string, f: AgendaFilters, today: string) {
  const api = useApi();
  const query = agendaQuery(f);
  return useQuery({
    queryKey: [...listKey(spaceId, 'agenda'), query, today],
    enabled: spaceId !== '',
    queryFn: () =>
      api.request('GET', `/api/spaces/${spaceId}/agenda?${query}`, { schema: AgendaResponse }),
    placeholderData: (prev) => prev,
  });
}
