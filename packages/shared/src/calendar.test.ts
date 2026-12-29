import { describe, expect, it } from 'vitest';
import { CalendarQuery, CalendarResponse, Occurrence } from './calendar.js';

describe('calendar schemas', () => {
  const q = { from: '2027-03-01', to: '2027-04-01', tz: 'Europe/Amsterdam' };

  it('CalendarQuery: dates, a known zone, to after from, types as a comma list', () => {
    expect(CalendarQuery.parse(q)).toEqual(q);
    expect(CalendarQuery.parse({ ...q, types: 'events,projects' }).types).toEqual([
      'events',
      'projects',
    ]);
    for (const bad of [
      { ...q, tz: 'Mars/Base' },
      { ...q, to: q.from },
      { ...q, to: '2027-02-28' },
      { ...q, from: '2027-02-30' },
      { ...q, from: '2027-03-01T00:00:00Z' },
      { ...q, types: 'events,notes' },
      { ...q, types: '' },
      { from: q.from, to: q.to },
    ]) {
      expect([bad, CalendarQuery.safeParse(bad).success]).toEqual([bad, false]);
    }
  });

  it('Occurrence and CalendarResponse', () => {
    const occ = {
      eventId: '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f',
      key: '2027-03-02',
      title: 'Holiday',
      startsAt: '2027-03-02T00:00:00.000Z',
      endsAt: '2027-03-03T00:00:00.000Z',
      allDay: true,
      startDate: '2027-03-02',
      endDate: '2027-03-02',
      timezone: 'Europe/Amsterdam',
      recurring: false,
      modified: false,
      location: 'Town hall',
      home: 'calendar',
    };
    expect(Occurrence.safeParse(occ).success).toBe(true);
    expect(Occurrence.safeParse({ ...occ, location: null }).success).toBe(true);
    expect(Occurrence.safeParse({ ...occ, location: undefined }).success).toBe(false);
    expect(CalendarResponse.safeParse({ events: [occ], tasks: [], projects: [] }).success).toBe(
      true,
    );
    expect(CalendarResponse.safeParse({ events: [occ], tasks: [] }).success).toBe(false);
  });
});
