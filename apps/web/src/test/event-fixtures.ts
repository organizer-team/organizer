import type { CalendarEvent } from '@organizer/shared';
import { personalSpace, sampleMe } from '../fixtures.ts';
import { deviceTimeZone } from '../lib/dates.ts';
import { uuid } from './para-fixtures.ts';

const S = personalSpace.id;
const ZONE = deviceTimeZone();
const ts = '2026-12-01T10:00:00.000Z';

/** An event as `GET /api/events/:id` returns it (timed, in the device zone). */
export function sampleEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: uuid(5001),
    spaceId: S,
    version: 3,
    createdAt: ts,
    updatedAt: ts,
    createdBy: sampleMe.id,
    updatedBy: sampleMe.id,
    archivedAt: null,
    archivedBy: null,
    home: 'calendar',
    folderId: null,
    title: 'Dentist',
    description: '',
    allDay: false,
    startLocal: '2030-01-18T09:00',
    endLocal: '2030-01-18T10:00',
    startDate: null,
    endDate: null,
    timezone: ZONE,
    rrule: null,
    exceptions: {},
    startsAt: '2030-01-18T09:00:00.000Z',
    endsAt: '2030-01-18T10:00:00.000Z',
    recurrenceEndsAt: '2030-01-18T10:00:00.000Z',
    location: null,
    position: 'a0',
    ...over,
  };
}
