import { AgendaResponse } from '@organizer/shared';
import { useQuery } from '@tanstack/react-query';
import { deviceTimeZone } from '../lib/dates.ts';
import { useApi } from './context.tsx';
import { listKey } from './keys.ts';

// The Agenda (plan section 5, step 5; NV-13, NV-14): `GET /api/spaces/:id/agenda` with the filters.

/** People: everyone, me, or picked members (user ids). */
export type AgendaPeople =
  { kind: 'everyone' } | { kind: 'me' } | { kind: 'members'; ids: string[] };

export interface AgendaFilters {
  people: AgendaPeople;
  /** Whole space (`null`) or the picked projects and areas (ids). */
  links: string[] | null;
  showTomorrow: boolean;
}

export const defaultAgendaFilters: AgendaFilters = {
  people: { kind: 'everyone' },
  links: null,
  showTomorrow: true,
};

const ids = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 100) : [];

/** The stored filters (a bad or old value gives the defaults). */
export function parseAgendaFilters(raw: unknown): AgendaFilters {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const p = (typeof r.people === 'object' && r.people !== null ? r.people : {}) as Record<
    string,
    unknown
  >;
  const people: AgendaPeople =
    p.kind === 'me'
      ? { kind: 'me' }
      : p.kind === 'members' && ids(p.ids).length > 0
        ? { kind: 'members', ids: ids(p.ids) }
        : { kind: 'everyone' };
  const links = r.links === null || r.links === undefined ? null : ids(r.links);
  return {
    people,
    links: links && links.length > 0 ? links : null,
    showTomorrow: typeof r.showTomorrow === 'boolean' ? r.showTomorrow : true,
  };
}

/** The per-device storage key of a space's Agenda filters. */
export const agendaPrefsKey = (spaceId: string) => `organizer.agenda.${spaceId}`;

/** The request's query string. */
export function agendaQuery(f: AgendaFilters, tz = deviceTimeZone()): string {
  const q = new URLSearchParams({ tz });
  if (f.people.kind === 'me') q.set('assignees', 'me');
  else if (f.people.kind === 'members') q.set('assignees', f.people.ids.join(','));
  if (f.links) q.set('links', f.links.join(','));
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
