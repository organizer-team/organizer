import { describe, expect, it } from 'vitest';
import {
  Calendar,
  CalendarQuery,
  CalendarResponse,
  CalendarUserSettings,
  CreateCalendarBody,
  PatchOccurrenceBody,
} from './calendar.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';
const UUID3 = '33333333-3333-4333-8333-333333333333';
const TS = '2026-12-20T10:00:00Z';

describe('calendar schemas', () => {
  it('parses Calendar and CalendarUserSettings', () => {
    const cal = Calendar.parse({
      id: UUID1,
      spaceId: UUID2,
      name: 'Work',
      color: 'indigo',
      timezone: 'Europe/Berlin',
      isDefault: true,
      position: 'a0',
      createdAt: TS,
      createdBy: UUID3,
      updatedAt: TS,
      updatedBy: UUID3,
      deletedAt: null,
      deletedBy: null,
      isVisible: true,
      colorOverride: null,
    });
    expect(cal.isDefault).toBe(true);

    const settings = CalendarUserSettings.parse({
      calendarId: UUID1,
      userId: UUID3,
      isVisible: false,
      colorOverride: 'red',
      updatedAt: TS,
    });
    expect(settings.isVisible).toBe(false);

    expect(CreateCalendarBody.parse({ name: 'Personal', timezone: 'UTC' }).name).toBe('Personal');
  });

  it('validates CalendarQuery, CalendarResponse, and PatchOccurrenceBody', () => {
    const q = CalendarQuery.parse({
      from: '2026-12-01',
      to: '2026-12-31',
      tz: 'UTC',
      types: 'events,tasks',
      calendarIds: UUID1,
    });
    expect(q.types).toEqual(['events', 'tasks']);
    expect(q.calendarIds).toEqual([UUID1]);

    expect(
      CalendarQuery.safeParse({ from: '2026-12-31', to: '2026-12-01', tz: 'UTC' }).success,
    ).toBe(false);

    const res = CalendarResponse.parse({
      events: [
        {
          entityId: UUID1,
          calendarId: UUID2,
          key: '2026-12-20T10:00',
          title: 'Standup',
          startsAt: TS,
          endsAt: TS,
          allDay: false,
          timezone: 'UTC',
          recurring: true,
          modified: false,
          location: null,
          paraRole: 'area',
        },
      ],
      tasks: [],
      projects: [{ id: UUID3, title: 'Ship', deadline: '2026-12-30', projectStatus: 'active' }],
    });
    expect(res.events).toHaveLength(1);
    expect(res.projects).toHaveLength(1);

    expect(
      PatchOccurrenceBody.parse({
        baseVersion: 2,
        scope: 'only_this',
        title: 'Moved Standup',
      }).scope,
    ).toBe('only_this');
  });
});
