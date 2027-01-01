import type { CalendarEvent, CalendarResponse, Occurrence } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { EventPanelRoute, TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { deviceTimeZone, setDateTimeFormat } from '../lib/dates.ts';
import { toInstant, toLocal } from '../lib/time.ts';
import { mockMatchMedia } from '../test-media.ts';
import { sampleEvent } from '../test/event-fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { fullTask, taskEntry, uuid } from '../test/para-fixtures.ts';
import { CALENDAR_PREFS_KEY, CalendarPage, HOUR_PX, isoWeek } from './CalendarPage.tsx';

const S = personalSpace.id;
const ZONE = deviceTimeZone();
const at = (local: string) => toInstant(local, ZONE).toISOString();

function occ(n: number, start: string, end: string, over: Partial<Occurrence> = {}): Occurrence {
  return {
    eventId: uuid(5000 + n),
    key: start,
    title: `Event ${n}`,
    startsAt: at(start),
    endsAt: at(end),
    allDay: false,
    timezone: ZONE,
    recurring: false,
    modified: false,
    location: null,
    home: 'calendar',
    ...over,
  };
}

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** A stateful fake: GET and PATCH of an event read and write one stored row per event. */
function calendarServer(data: Partial<CalendarResponse>, spaceId = S) {
  const ranges: URLSearchParams[] = [];
  const calls: Call[] = [];
  /** Requests in flight on the event write routes (the most seen at once in `maxInFlight`). */
  const flight = { now: 0, max: 0, delay: 0 };
  const answer: CalendarResponse = { events: [], tasks: [], projects: [], ...data };
  const local = (iso: string) => toLocal(iso, ZONE);
  const rows = new Map<string, CalendarEvent>();
  for (const o of answer.events) {
    if (rows.has(o.eventId)) continue;
    rows.set(
      o.eventId,
      sampleEvent({
        id: o.eventId,
        spaceId,
        version: 7,
        title: o.title,
        allDay: o.allDay,
        ...(o.allDay
          ? { startLocal: null, endLocal: null, startDate: o.startDate!, endDate: o.endDate! }
          : { startLocal: o.key, endLocal: local(o.endsAt).slice(0, 16), timezone: ZONE }),
        rrule: o.recurring ? (rruleOf.get(o.eventId) ?? 'FREQ=WEEKLY;BYDAY=WE') : null,
      }),
    );
  }
  /** Writes a series body into the row and moves its single occurrence. */
  const apply = (id: string, body: Record<string, unknown>) => {
    const row = rows.get(id)!;
    const next = { ...row, version: row.version + 1 } as CalendarEvent;
    for (const k of ['startLocal', 'endLocal', 'startDate', 'endDate', 'rrule', 'title'] as const)
      if (k in body) (next as Record<string, unknown>)[k] = body[k];
    rows.set(id, next);
    answer.events = answer.events.map((o) =>
      o.eventId !== id || (o.recurring && o.key !== row.startLocal)
        ? o
        : next.allDay
          ? { ...o, startDate: next.startDate!, endDate: next.endDate! }
          : {
              ...o,
              key: next.startLocal!,
              startsAt: at(next.startLocal!),
              endsAt: at(next.endLocal!),
            },
    );
    return next;
  };
  const track = async <T,>(f: () => Promise<T>): Promise<T> => {
    flight.now += 1;
    flight.max = Math.max(flight.max, flight.now);
    try {
      if (flight.delay) await new Promise((r) => setTimeout(r, flight.delay));
      return await f();
    } finally {
      flight.now -= 1;
    }
  };
  server.use(
    http.get(`${API}/api/spaces/${spaceId}/calendar`, ({ request }) => {
      ranges.push(new URL(request.url).searchParams);
      return HttpResponse.json(answer);
    }),
    http.get(`${API}/api/spaces/${spaceId}/members`, () => HttpResponse.json({ members: [] })),
    http.get(`${API}/api/events/:id/links`, () =>
      HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
    ),
    http.get(`${API}/api/events/:id`, ({ params }) => {
      const row = rows.get(String(params.id));
      return row
        ? HttpResponse.json(row)
        : HttpResponse.json(sampleEvent({ id: String(params.id), spaceId, version: 7 }));
    }),
    http.patch(`${API}/api/events/:id`, ({ request, params }) =>
      track(async () => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
        return HttpResponse.json(apply(String(params.id), body));
      }),
    ),
    http.patch(`${API}/api/events/:id/occurrences/:key`, ({ request, params }) =>
      track(async () => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
        const id = String(params.id);
        if (body.scope === 'all') return HttpResponse.json({ event: apply(id, body) });
        const row = rows.get(id)!;
        const next = { ...row, version: row.version + 1 };
        rows.set(id, next);
        return HttpResponse.json({ event: next });
      }),
    ),
    http.patch(`${API}/api/tasks/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
      return HttpResponse.json(
        fullTask(taskEntry(1, { id: String(params.id) }), {
          dueDate: body.dueDate as string,
          version: 2,
        }),
      );
    }),
  );
  return { ranges, calls, rows, flight };
}
/** Rules of recurring fixture events (default weekly on Wednesday). */
const rruleOf = new Map<string, string>();

function renderAt(url: string) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/calendar',
        element: <CalendarPage />,
        children: [
          { path: 'events/:eventId', element: <EventPanelRoute /> },
          { path: 'tasks/:taskId', element: <TaskPanelRoute /> },
        ],
      },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [url] },
  );
  const view = render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router, view };
}

const WEEK = `/s/${S}/calendar?view=week&date=2030-01-16`;
const block = (name: RegExp) => screen.findByRole('button', { name });
const px = (minutes: number) => (minutes * HOUR_PX) / 60;
/** The length in minutes of a timed body. */
const minutes = (b: { startLocal: string; endLocal: string } | undefined) =>
  b ? (new Date(b.endLocal).getTime() - new Date(b.startLocal).getTime()) / 60_000 : NaN;

beforeEach(() => {
  setDateTimeFormat({ dateFormat: 'mdy', timeFormat: '12h' });
  mockMatchMedia({ width: 1440 });
  // the time grid: 7 columns of 100 px, the top at 0
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    width: 700,
    height: 24 * HOUR_PX,
    right: 700,
    bottom: 24 * HOUR_PX,
    toJSON: () => ({}),
  });
});
afterEach(() => {
  setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function drag(el: Element, from: [number, number], to: [number, number]) {
  fireEvent.pointerDown(el, { clientX: from[0], clientY: from[1], button: 0, pointerId: 1 });
  fireEvent.pointerMove(window, { clientX: to[0], clientY: to[1], pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: to[0], clientY: to[1], pointerId: 1 });
}

function dataTransfer() {
  const data: Record<string, string> = {};
  return {
    data,
    types: ['text/plain'],
    effectAllowed: 'all',
    dropEffect: 'move',
    setData: (k: string, v: string) => {
      data[k] = v;
    },
    getData: (k: string) => data[k] ?? '',
  };
}

describe('Calendar views and URL', () => {
  it('Week by default (Monday start), then Month and Day: URL and the stored view', async () => {
    const { ranges } = calendarServer({});
    const { router } = renderAt(`/s/${S}/calendar?date=2030-01-16`);
    await waitFor(() => expect(ranges.length).toBe(1));
    expect(ranges[0]!.get('from')).toBe('2030-01-14');
    expect(ranges[0]!.get('to')).toBe('2030-01-21');
    expect(ranges[0]!.get('tz')).toBe(ZONE);
    expect(screen.getByRole('button', { name: 'Week' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Month' }));
    expect(router.state.location.search).toBe('?date=2030-01-16&view=month');
    await waitFor(() => expect(ranges.at(-1)!.get('from')).toBe('2029-12-31'));
    expect(ranges.at(-1)!.get('to')).toBe('2030-02-11');
    expect(JSON.parse(localStorage.getItem(CALENDAR_PREFS_KEY) ?? '{}')).toEqual({ view: 'month' });
    await userEvent.click(screen.getByRole('button', { name: 'Day' }));
    await waitFor(() => expect(ranges.at(-1)!.get('to')).toBe('2030-01-17'));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(router.state.location.search).toContain('date=2030-01-17');
  });

  it('the stored view is used without ?view', async () => {
    localStorage.setItem(CALENDAR_PREFS_KEY, JSON.stringify({ view: 'month' }));
    calendarServer({});
    renderAt(`/s/${S}/calendar?date=2030-01-16`);
    expect(await screen.findByRole('button', { name: 'Month' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: /^January\s2030$/ }),
    ).toBeInTheDocument();
  });

  it('header (Calendar.dc.html): the month as the title, "Week N" beside it', async () => {
    calendarServer({});
    renderAt(`/s/${S}/calendar?date=2026-12-22&view=week`);
    expect(
      await screen.findByRole('heading', { level: 1, name: /^December\s2026$/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('Week 52')).toBeInTheDocument();
    expect(isoWeek('2027-01-01')).toBe(53);
    expect(isoWeek('2030-01-16')).toBe(3);
  });

  it('today shows the current-time line', async () => {
    calendarServer({});
    renderAt(`/s/${S}/calendar?view=week`);
    expect(await screen.findByTestId('now-line')).toBeInTheDocument();
  });
});

describe('Calendar content', () => {
  it('overlapping events side by side; all-day band; task chips (done struck through)', async () => {
    calendarServer({
      events: [
        occ(1, '2030-01-16T09:00', '2030-01-16T10:00'),
        occ(2, '2030-01-16T09:30', '2030-01-16T11:00'),
        occ(3, '2030-01-15', '2030-01-17', {
          allDay: true,
          key: '2030-01-15',
          startDate: '2030-01-15',
          endDate: '2030-01-16',
          startsAt: '2030-01-15T00:00:00.000Z',
          endsAt: '2030-01-17T00:00:00.000Z',
          title: 'Trip',
        }),
      ],
      tasks: [
        fullTask(taskEntry(1, { title: 'Pay rent' }), { dueDate: '2030-01-16' }),
        fullTask(taskEntry(2, { title: 'Call mum' }), {
          dueDate: '2030-01-16',
          status: 'done',
          done: true,
        }),
      ],
    });
    renderAt(WEEK);
    const a = await block(/^Event 1,\s*9:00\sAM\s*–\s*10:00\sAM/);
    const b = await block(/^Event 2,\s*9:30\sAM\s*–\s*11:00\sAM/);
    expect(a.style.width).toBe('50%');
    expect(a.style.left).toBe('0%');
    expect(b.style.left).toBe('50%');
    expect(a.style.top).toBe(`${px(540)}px`);
    const band = screen.getByRole('region', { name: 'All day' });
    expect(
      within(band).getByRole('button', { name: 'Trip, all day' }).parentElement!.style.gridColumn,
    ).toBe('2 / 4');
    expect(within(band).getByRole('link', { name: 'Task: Pay rent' })).toBeInTheDocument();
    expect(within(band).getByRole('link', { name: 'Task: Call mum, done' })).toHaveClass(
      'line-through',
    );
  });

  it('project deadlines are read-only chips in the all-day band (Calendar.dc.html)', async () => {
    calendarServer({
      projects: [{ id: uuid(7001), title: 'Tax return', deadline: '2030-01-16', status: 'active' }],
    });
    renderAt(WEEK);
    const band = await screen.findByRole('region', { name: 'All day' });
    const chip = await within(band).findByRole('link', { name: 'Project deadline: Tax return' });
    expect(chip).toHaveTextContent('⚑ Deadline: Tax return');
    expect(chip).toHaveAttribute('href', `/s/${S}/projects/${uuid(7001)}`);
    expect(chip).not.toHaveAttribute('draggable', 'true');
  });

  it('narrow: a list by day and Day view, no Week or Month', async () => {
    mockMatchMedia({ width: 500 });
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    const day = await screen.findByRole('region', { name: 'Wed, Jan 16' });
    expect(within(day).getByRole('button', { name: 'Event 1' })).toBeInTheDocument();
    expect(within(day).getByText('9:00 AM – 10:00 AM')).toBeInTheDocument();
    // below 600 px the view switch is in the Filters sheet (2026-12-29)
    await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    expect(within(sheet).getByRole('button', { name: 'List' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(within(sheet).queryByRole('button', { name: 'Week' })).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Day' })).toBeInTheDocument();
  });

  it('600–767 px: the List / Day switch stays in the toolbar', async () => {
    mockMatchMedia({ width: 700 });
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    await screen.findByRole('region', { name: 'Wed, Jan 16' });
    expect(screen.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'Day' })).toBeInTheDocument();
  });
});

describe('Calendar interactions', () => {
  it('drag an event to the next day and 30 minutes later; Undo moves it back', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    // Wednesday is column 2 (x 200–300); 24 px = 30 minutes
    drag(ev, [250, 100], [350, 124]);
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}`,
        body: { baseVersion: 7, startLocal: '2030-01-17T09:30', endLocal: '2030-01-17T10:30' },
      }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls[1]?.body).toEqual({
        baseVersion: 8,
        startLocal: '2030-01-16T09:00',
        endLocal: '2030-01-16T10:00',
      }),
    );
  });

  it('Undo of a move after someone else changed the event: nothing sent, "Changed by … since"', async () => {
    const { calls, rows } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')],
    });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    drag(ev, [250, 100], [350, 124]);
    const undo = await screen.findByRole('button', { name: 'Undo' });
    const row = rows.get(uuid(5001))!;
    rows.set(uuid(5001), { ...row, version: row.version + 1, title: 'Renamed' });
    await userEvent.click(undo);
    expect(await screen.findByText(/since — can’t undo$/)).toBeVisible();
    expect(calls).toHaveLength(1);
  });

  it('drag the bottom edge to resize', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { view } = renderAt(WEEK);
    await block(/^Event 1/);
    const edge = view.container.querySelector('[data-resize]')!;
    drag(edge, [250, 100], [250, 124]);
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-16T09:00',
        endLocal: '2030-01-16T10:30',
      }),
    );
  });

  it('keyboard: arrows move by 15 minutes or a day, Shift+arrows resize', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    ev.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() =>
      expect(calls[0]?.body).toEqual(
        expect.objectContaining({ startLocal: '2030-01-16T09:15', endLocal: '2030-01-16T10:15' }),
      ),
    );
    fireEvent.keyDown(await block(/^Event 1/), { key: 'ArrowDown', shiftKey: true });
    await waitFor(() => expect(calls.length).toBe(2));
    fireEvent.keyDown(await block(/^Event 1/), { key: 'ArrowLeft' });
    await waitFor(() => expect(calls.length).toBe(3));
    const bodies = calls.map((c) => c.body as { startLocal: string; endLocal: string });
    // Shift+Down lengthens (the start stays), Left moves one day back
    expect(minutes(bodies[1]) - minutes(bodies[0])).toBe(15);
    expect(bodies[2]?.startLocal.slice(0, 10)).toBe('2030-01-15');
  });

  it('a recurring event asks for the scope; "Only this event" patches the occurrence', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [250, 148]);
    const dialog = await screen.findByRole('dialog', { name: 'Change a repeating event' });
    expect(within(dialog).getByRole('button', { name: 'This and following' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'All events' })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Only this event' }));
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}/occurrences/2030-01-16T09%3A00`,
        body: {
          baseVersion: 7,
          scope: 'this',
          startLocal: '2030-01-16T10:00',
          endLocal: '2030-01-16T11:00',
        },
      }),
    );
  });

  it('recurring "All events" shifts the series by the same difference; Cancel changes nothing', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [250, 124]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(calls).toEqual([]);
    drag(await block(/^Event 1/), [250, 100], [250, 124]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'All events' }),
    );
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        scope: 'all',
        startLocal: '2030-01-16T09:30',
        endLocal: '2030-01-16T10:30',
      }),
    );
  });

  it('weekly Wed → Thu with "All events" rewrites BYDAY in the same body', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [350, 100]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'All events' }),
    );
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        scope: 'all',
        startLocal: '2030-01-17T09:00',
        endLocal: '2030-01-17T10:00',
        rrule: 'FREQ=WEEKLY;BYDAY=TH',
      }),
    );
  });

  it('weekly Wed → Thu with "This and following" rewrites BYDAY in the same body', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [350, 100]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'This and following' }),
    );
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}/occurrences/2030-01-16T09%3A00`,
        body: {
          baseVersion: 7,
          scope: 'following',
          startLocal: '2030-01-17T09:00',
          endLocal: '2030-01-17T10:00',
          rrule: 'FREQ=WEEKLY;BYDAY=TH',
        },
      }),
    );
  });

  it('Undo after "All events" uses the series PATCH with the old times and rule', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [350, 100]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'All events' }),
    );
    await waitFor(() => expect(calls.length).toBe(1));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls[1]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}`,
        body: {
          baseVersion: 8,
          startLocal: '2030-01-16T09:00',
          endLocal: '2030-01-16T10:00',
          rrule: 'FREQ=WEEKLY;BYDAY=WE',
        },
      }),
    );
  });

  it('Undo after "Only this event" patches the same occurrence key', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [250, 148]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Only this event' }),
    );
    await waitFor(() => expect(calls.length).toBe(1));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls[1]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}/occurrences/2030-01-16T09%3A00`,
        body: {
          baseVersion: 8,
          scope: 'this',
          startLocal: '2030-01-16T09:00',
          endLocal: '2030-01-16T10:00',
        },
      }),
    );
  });

  it('"This and following" on a COUNT rule sends the remaining count', async () => {
    const { calls, rows } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    // the series starts four weeks earlier: 2030-01-16 is its 5th occurrence of 10
    const row = rows.get(uuid(5001))!;
    rows.set(uuid(5001), {
      ...row,
      startLocal: '2029-12-19T09:00',
      endLocal: '2029-12-19T10:00',
      rrule: 'FREQ=WEEKLY;BYDAY=WE;COUNT=10',
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [350, 100]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'This and following' }),
    );
    await waitFor(() =>
      expect((calls[0]?.body as { rrule: string }).rrule).toBe('FREQ=WEEKLY;BYDAY=TH;COUNT=6'),
    );
  });

  it('a start-only override keeps the series length from its own start (no false conflict)', async () => {
    const { calls, rows } = calendarServer({
      events: [
        occ(1, '2030-01-16T11:00', '2030-01-16T12:00', {
          recurring: true,
          modified: true,
          key: '2030-01-16T09:00',
        }),
      ],
    });
    const row = rows.get(uuid(5001))!;
    rows.set(uuid(5001), {
      ...row,
      startLocal: '2030-01-16T09:00',
      endLocal: '2030-01-16T10:00',
      exceptions: { '2030-01-16T09:00': { fields: { startLocal: '2030-01-16T11:00' } } },
    });
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, px(660) + 10], [250, px(690) + 10]);
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Only this event' }),
    );
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        scope: 'this',
        startLocal: '2030-01-16T11:30',
        endLocal: '2030-01-16T12:30',
      }),
    );
  });

  it('keyboard focus stays on the event across two arrow presses', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    ev.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Event 1/));
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() => expect(calls.length).toBe(2));
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Event 1/));
    expect(calls[1]?.body).toEqual({
      baseVersion: 8,
      startLocal: '2030-01-16T09:30',
      endLocal: '2030-01-16T10:30',
    });
  });

  it('after an "All events" keyboard move, focus follows the occurrence to its new key', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { recurring: true })],
    });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    ev.focus();
    await userEvent.keyboard('{ArrowRight}');
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'All events' }),
    );
    await waitFor(() => expect(calls.length).toBe(1));
    await waitFor(() =>
      expect((document.activeElement as HTMLElement | null)?.dataset.occurrence).toBe(
        `${uuid(5001)}|2030-01-17T09:00`,
      ),
    );
  });

  it('moves of one event are sent one after the other', async () => {
    const { calls, flight } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')],
    });
    flight.delay = 40;
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    fireEvent.keyDown(ev, { key: 'ArrowDown' });
    fireEvent.keyDown(await block(/^Event 1/), { key: 'ArrowDown' });
    await waitFor(() => expect(calls.length).toBe(2));
    expect(flight.max).toBe(1);
    expect(calls.map((c) => (c.body as { baseVersion: number }).baseVersion)).toEqual([7, 8]);
    expect((calls[1]?.body as { startLocal: string }).startLocal).toBe('2030-01-16T09:30');
  });

  it('an event changed elsewhere meanwhile: rolled back with the conflict toast, nothing sent', async () => {
    const { calls, rows } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')],
    });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    const row = rows.get(uuid(5001))!;
    rows.set(uuid(5001), {
      ...row,
      version: 9,
      startLocal: '2030-01-16T11:00',
      endLocal: '2030-01-16T12:00',
    });
    drag(ev, [250, 100], [250, 148]);
    expect(
      await screen.findByText(/^Updated by .* — your change was not applied$/),
    ).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it('an all-day band event moves by days with the keyboard and by dragging', async () => {
    const { calls } = calendarServer({
      events: [
        occ(1, '2030-01-16', '2030-01-17', {
          allDay: true,
          key: '2030-01-16',
          startDate: '2030-01-16',
          endDate: '2030-01-16',
          startsAt: '2030-01-16T00:00:00.000Z',
          endsAt: '2030-01-17T00:00:00.000Z',
        }),
      ],
    });
    renderAt(WEEK);
    const band = await block(/^Event 1\s*,\s*all day/);
    fireEvent.keyDown(band, { key: 'ArrowRight' });
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startDate: '2030-01-17',
        endDate: '2030-01-17',
      }),
    );
    // dragged from Thursday (column 3) to Saturday (column 5)
    drag(await block(/^Event 1\s*,\s*all day/), [350, 10], [550, 10]);
    await waitFor(() =>
      expect(calls[1]?.body).toEqual({
        baseVersion: 8,
        startDate: '2030-01-19',
        endDate: '2030-01-19',
      }),
    );
  });

  it('drag on empty time opens a new event with that range', async () => {
    calendarServer({});
    const { router } = renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    drag(wed, [250, px(8 * 60)], [250, px(10 * 60)]);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/new`));
    expect(router.state.location.search).toBe('?view=week&date=2030-01-16');
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(within(panel).getByLabelText('Start date')).toHaveAttribute('data-value', '2030-01-16');
    expect(within(panel).getByLabelText('Start time')).toHaveValue('8:00 AM');
    expect(within(panel).getByLabelText('End time')).toHaveValue('10:00 AM');
  });

  it('a task chip dropped on another day gets that due date', async () => {
    const task = fullTask(taskEntry(1, { title: 'Pay rent' }), {
      dueDate: '2030-01-16',
      version: 1,
    });
    const { calls } = calendarServer({ tasks: [task] });
    renderAt(WEEK);
    const chip = await screen.findByRole('link', { name: 'Task: Pay rent' });
    const dt = dataTransfer();
    fireEvent.dragStart(chip, { dataTransfer: dt });
    const target = screen.getByRole('list', { name: 'Tasks Fri, Jan 18' });
    fireEvent.dragOver(target, { dataTransfer: dt });
    fireEvent.drop(target, { dataTransfer: dt });
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/tasks/${task.id}`,
        body: { baseVersion: 1, dueDate: '2030-01-18' },
      }),
    );
    expect(await screen.findByText('Due date changed')).toBeInTheDocument();
  });

  it('month: a task chip dropped on another day cell', async () => {
    const task = fullTask(taskEntry(1, { title: 'Pay rent' }), {
      dueDate: '2030-01-16',
      version: 1,
    });
    const { calls } = calendarServer({ tasks: [task] });
    renderAt(`/s/${S}/calendar?view=month&date=2030-01-16`);
    const chip = await screen.findByRole('link', { name: 'Task: Pay rent' });
    const dt = dataTransfer();
    fireEvent.dragStart(chip, { dataTransfer: dt });
    const cell = screen.getByRole('group', { name: 'Thu, Jan 24' });
    fireEvent.dragOver(cell, { dataTransfer: dt });
    fireEvent.drop(cell, { dataTransfer: dt });
    await waitFor(() => expect(calls[0]?.body).toEqual({ baseVersion: 1, dueDate: '2030-01-24' }));
  });

  it('a failed move rolls back with the toast', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    server.use(
      http.patch(`${API}/api/events/:id`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    renderAt(WEEK);
    drag(await block(/^Event 1/), [250, 100], [250, 148]);
    expect(await screen.findByText('Couldn’t update. Try again')).toBeInTheDocument();
    expect((await block(/^Event 1/)).style.top).toBe(`${px(540)}px`);
  });

  it('viewer: no drag, keyboard moves or create', async () => {
    const viewer = sampleSpaces[2]!.id;
    const { calls } = calendarServer(
      { events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] },
      viewer,
    );
    const { router } = renderAt(`/s/${viewer}/calendar?view=week&date=2030-01-16`);
    const ev = await block(/^Event 1/);
    drag(ev, [250, 100], [350, 148]);
    fireEvent.keyDown(ev, { key: 'ArrowDown' });
    drag(screen.getByRole('group', { name: 'Thu, Jan 17' }), [350, 400], [350, 500]);
    expect(screen.queryByRole('button', { name: 'New event' })).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(router.state.location.pathname).toBe(`/s/${viewer}/calendar`);
  });
});

describe('Calendar "In Inbox" markers (P13Markers)', () => {
  it('week: an unsent event chip and an unsent task chip have the marker link', async () => {
    calendarServer({
      events: [
        occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { title: 'Unsent', home: 'inbox' }),
        occ(2, '2030-01-16T11:00', '2030-01-16T12:00', { title: 'Filed' }),
      ],
      tasks: [
        fullTask(taskEntry(1, { title: 'Pay rent', home: 'inbox' }), { dueDate: '2030-01-16' }),
      ],
    });
    renderAt(`/s/${S}/calendar?view=week&date=2030-01-16`);
    await screen.findByRole('button', { name: /^Unsent/ });
    // a link of its own over the chip's corner (never inside the button)
    expect(
      screen.getByRole('link', { name: 'In Inbox: open Unsent in the Inbox' }),
    ).toHaveAttribute('href', `/s/${S}/inbox/items/${uuid(5001)}`);
    expect(screen.queryByRole('link', { name: /open Filed in the Inbox/ })).toBeNull();
    expect(
      screen.getByRole('link', { name: 'In Inbox: open Pay rent in the Inbox' }),
    ).toHaveAttribute('href', `/s/${S}/inbox/items/${taskEntry(1).id}`);
  });

  it('month: an unsent event has the marker link next to its entry', async () => {
    calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00', { title: 'Unsent', home: 'inbox' })],
    });
    renderAt(`/s/${S}/calendar?view=month&date=2030-01-16`);
    await screen.findByRole('button', { name: /Unsent/ });
    const link = screen.getByRole('link', { name: 'In Inbox: open Unsent in the Inbox' });
    expect(link.closest('button')).toBeNull();
  });
});

describe('Calendar on touch screens (2026-12-29)', () => {
  const touch = { pointerType: 'touch', pointerId: 7, button: 0, isPrimary: true };
  const down = (el: Element, x: number, y: number) =>
    fireEvent.pointerDown(el, { ...touch, clientX: x, clientY: y });
  const move = (x: number, y: number) =>
    fireEvent.pointerMove(window, { ...touch, clientX: x, clientY: y });
  const up = (x: number, y: number) =>
    fireEvent.pointerUp(window, { ...touch, clientX: x, clientY: y });
  /** The long-press hold: the fake clock passes it, no real wait. */
  const hold = (ms = 450) => act(() => vi.advanceTimersByTime(ms));
  // the page renders with real timers; only the gesture runs on the fake clock
  const fakeClock = () =>
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'Date',
        'requestAnimationFrame',
        'cancelAnimationFrame',
      ],
    });
  /** jsdom has no layout: the time grid scrolls (500 px tall, a stored scrollTop, scroll events). */
  const scrollable = (container: HTMLElement) => {
    const el = container.querySelector<HTMLElement>('[data-calendar-grid] .overflow-y-auto')!;
    let top = 0;
    const max = 24 * HOUR_PX - 500;
    Object.defineProperty(el, 'scrollHeight', { configurable: true, get: () => 24 * HOUR_PX });
    Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => 500 });
    Object.defineProperty(el, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(max, v));
        el.dispatchEvent(new Event('scroll'));
      },
    });
    return el;
  };
  afterEach(() => {
    vi.useRealTimers();
  });

  it('a tap on an event opens it', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { router } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    fakeClock();
    down(ev, 250, 100);
    hold(100);
    up(250, 100);
    hold(1000);
    expect(ev).not.toHaveClass('ring-2');
    fireEvent.click(ev);
    vi.useRealTimers();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`),
    );
  });

  it('a lifted event is put down when the grid scrolls and after 4 s without a touch', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { view } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    const grid = scrollable(view.container);
    fakeClock();
    down(ev, 250, 100);
    hold();
    up(250, 100);
    expect(ev).toHaveClass('ring-2');
    act(() => {
      grid.scrollTop = 100;
    });
    expect(ev).not.toHaveClass('ring-2');
    down(ev, 250, 100);
    hold();
    up(250, 100);
    expect(ev).toHaveClass('ring-2');
    hold(3900);
    expect(ev).toHaveClass('ring-2');
    hold(200);
    expect(ev).not.toHaveClass('ring-2');
  });

  it('a touch drag held at the bottom edge scrolls the grid and moves the preview', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { view } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    const grid = scrollable(view.container);
    grid.scrollTop = 0;
    fakeClock();
    down(ev, 250, 100);
    hold();
    // window.innerHeight is 768 in jsdom: 760 is inside the bottom edge zone
    move(250, 760);
    // the preview's place in the week: past midnight it continues on the next day (2026-12-30)
    const place = () =>
      (Number(/translateX\((-?[\d.]+)%\)/.exec(ev.style.transform)?.[1] ?? 0) / 100) * px(1440) +
      parseFloat(ev.style.top);
    const before = place();
    hold(500);
    expect(grid.scrollTop).toBeGreaterThan(0);
    expect(place()).toBeGreaterThan(before);
    up(250, 760);
    vi.useRealTimers();
    await waitFor(() => expect(calls).toHaveLength(1));
  });

  it('a band entry gets the lift while a touch drags it', async () => {
    calendarServer({
      events: [
        occ(1, '2030-01-16', '2030-01-17', {
          allDay: true,
          key: '2030-01-16',
          startDate: '2030-01-16',
          endDate: '2030-01-16',
          startsAt: '2030-01-16T00:00:00.000Z',
          endsAt: '2030-01-17T00:00:00.000Z',
        }),
      ],
    });
    renderAt(WEEK);
    const band = await block(/^Event 1\s*,\s*all day/);
    fakeClock();
    down(band, 250, 10);
    expect(band).not.toHaveClass('ring-2');
    hold();
    expect(band).toHaveClass('ring-2');
    fireEvent.pointerCancel(window, { ...touch, clientX: 250, clientY: 10 });
    expect(band).not.toHaveClass('ring-2');
  });

  it('mouse: a click on an event in the edge zone with 1 px jitter opens it, nothing saved', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { router, view } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    scrollable(view.container);
    // the bottom edge zone (window.innerHeight 768 in jsdom), room to scroll down
    fakeClock();
    fireEvent.pointerDown(ev, { clientX: 250, clientY: 760, button: 0, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 250, clientY: 761, pointerId: 1 });
    hold(500);
    fireEvent.pointerUp(window, { clientX: 250, clientY: 761, pointerId: 1 });
    fireEvent.click(ev);
    vi.useRealTimers();
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`),
    );
    expect(calls).toEqual([]);
  });

  it('a tap on empty time creates nothing', async () => {
    const { calls } = calendarServer({});
    const { router } = renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    fakeClock();
    down(wed, 250, px(8 * 60));
    up(250, px(8 * 60));
    hold(1000);
    expect(screen.queryByTestId('create-draft')).toBeNull();
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar`);
    expect(calls).toEqual([]);
  });

  it('a long-press on empty time starts a draft; the release opens the form at that slot', async () => {
    calendarServer({});
    const { router } = renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    fakeClock();
    down(wed, 250, px(8 * 60));
    expect(screen.queryByTestId('create-draft')).toBeNull();
    hold();
    expect(screen.getByTestId('create-draft')).toBeInTheDocument();
    up(250, px(8 * 60));
    vi.useRealTimers();
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/new`));
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(within(panel).getByLabelText('Start time')).toHaveValue('8:00 AM');
    expect(within(panel).getByLabelText('End time')).toHaveValue('9:00 AM');
  });

  it('a long-press on empty time then a drag extends the draft', async () => {
    calendarServer({});
    renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    fakeClock();
    down(wed, 250, px(8 * 60));
    hold();
    move(250, px(10 * 60));
    up(250, px(10 * 60));
    vi.useRealTimers();
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(within(panel).getByLabelText('Start time')).toHaveValue('8:00 AM');
    expect(within(panel).getByLabelText('End time')).toHaveValue('10:00 AM');
  });

  it('a long-press lifts an event, a drag moves it; the click after is swallowed', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { router } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    fakeClock();
    down(ev, 250, 100);
    hold();
    expect(ev).toHaveClass('ring-2');
    move(350, 124);
    up(350, 124);
    fireEvent.click(ev);
    vi.useRealTimers();
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-17T09:30',
        endLocal: '2030-01-17T10:30',
      }),
    );
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar`);
  });

  it('a lift released in place shows the handle; dragging the handle resizes', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { router } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    fakeClock();
    down(ev, 250, 100);
    hold();
    up(250, 100);
    fireEvent.click(ev);
    expect(calls).toEqual([]);
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar`);
    const handle = screen.getByTestId('resize-handle');
    vi.useRealTimers();
    down(handle, 250, 100);
    move(250, 124);
    up(250, 124);
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-16T09:00',
        endLocal: '2030-01-16T10:30',
      }),
    );
  });

  it('moving before the long-press scrolls: no lift, no move, no draft', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { router } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    const wed = screen.getByRole('group', { name: 'Wed, Jan 16' });
    fakeClock();
    down(ev, 250, 100);
    move(250, 130);
    hold();
    move(250, 200);
    up(250, 200);
    down(wed, 250, px(14 * 60));
    move(250, px(14 * 60) + 40);
    hold();
    up(250, px(14 * 60) + 40);
    expect(ev).not.toHaveClass('ring-2');
    expect(screen.queryByTestId('create-draft')).toBeNull();
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar`);
  });

  it('pointercancel after the lift saves nothing', async () => {
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    fakeClock();
    down(ev, 250, 100);
    hold();
    move(350, 124);
    fireEvent.pointerCancel(window, { ...touch, clientX: 350, clientY: 124 });
    up(350, 124);
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
  });

  it('narrow (a phone): a long-press drag in Day view moves the event', async () => {
    mockMatchMedia({ width: 400 });
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(`/s/${S}/calendar?view=day&date=2030-01-16`);
    const ev = await block(/^Event 1/);
    fakeClock();
    down(ev, 100, 100);
    hold();
    move(100, 148);
    up(100, 148);
    vi.useRealTimers();
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-16T10:00',
        endLocal: '2030-01-16T11:00',
      }),
    );
  });
});

/** An all-day occurrence over `startDate`–`endDate` (end inclusive). */
const allDay = (n: number, startDate: string, endDate: string, over: Partial<Occurrence> = {}) =>
  occ(n, startDate, endDate, {
    allDay: true,
    key: startDate,
    startDate,
    endDate,
    startsAt: `${startDate}T00:00:00.000Z`,
    endsAt: `${endDate}T00:00:00.000Z`,
    ...over,
  });
const MONTH = `/s/${S}/calendar?view=month&date=2030-01-16`;
/** Month (Monday start): six week rows of 100 px from 2029-12-31, the columns 100 px wide. */
function monthRects() {
  const base = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const row = this.getAttribute('data-week-row');
    if (row === null) return base.call(this);
    const top = Number(row) * 100;
    return {
      x: 0,
      y: top,
      left: 0,
      top,
      width: 700,
      height: 100,
      right: 700,
      bottom: top + 100,
      toJSON: () => ({}),
    };
  });
}
/** The centre of a Month day (row, column). */
const cell = (row: number, col: number): [number, number] => [col * 100 + 50, row * 100 + 50];

describe('Calendar: multi-day timed events (2026-12-30)', () => {
  const late = () => occ(1, '2030-01-15T17:45', '2030-01-16T00:45', { title: 'Late show' });

  it('Tue 17:45 – Wed 00:45: two segments with the continuation, nothing in All day', async () => {
    calendarServer({ events: [late()] });
    const { router } = renderAt(WEEK);
    const first = await block(/^Late show,\s*5:45\sPM ↦ ends Wed\s12:45\sAM/);
    const second = screen.getByRole('button', { name: /^Late show,\s*from Tue\s5:45\sPM/ });
    expect(first.style.top).toBe(`${px(17 * 60 + 45)}px`);
    expect(first.style.height).toBe(`${px(6 * 60 + 15)}px`);
    expect(second.style.top).toBe('0px');
    expect(second.style.height).toBe(`${px(45)}px`);
    expect(within(screen.getByRole('group', { name: 'Tue, Jan 15' })).getByText(/Late show/));
    expect(within(screen.getByRole('group', { name: 'Wed, Jan 16' })).getByText(/Late show/));
    const band = screen.getByRole('region', { name: 'All day' });
    expect(within(band).queryByRole('button')).toBeNull();
    // the segments share the hover and open the same event
    fireEvent.pointerEnter(second);
    expect(first).toHaveClass('ring-1');
    expect(second).toHaveClass('ring-1');
    fireEvent.pointerLeave(second);
    expect(first).not.toHaveClass('ring-1');
    await userEvent.click(second);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`),
    );
  });

  it('dragging the second day’s segment moves the whole event by a day', async () => {
    const { calls } = calendarServer({ events: [late()] });
    renderAt(WEEK);
    const second = await block(/^Late show,\s*from Tue/);
    drag(second, [250, 10], [350, 10]);
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-16T17:45',
        endLocal: '2030-01-17T00:45',
      }),
    );
  });

  it('only the last segment resizes; it changes the whole event’s end', async () => {
    const { calls } = calendarServer({ events: [late()] });
    renderAt(WEEK);
    const first = await block(/^Late show,\s*5:45\sPM/);
    expect(first.querySelector('[data-resize]')).toBeNull();
    const second = screen.getByRole('button', { name: /^Late show,\s*from Tue/ });
    drag(second.querySelector('[data-resize]')!, [250, px(45)], [250, px(105)]);
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-15T17:45',
        endLocal: '2030-01-16T01:45',
      }),
    );
  });

  it('Month: a timed multi-day event is an entry on each covered day', async () => {
    calendarServer({ events: [occ(1, '2030-01-15T20:00', '2030-01-17T09:00', { title: 'Trip' })] });
    renderAt(MONTH);
    for (const d of ['Tue, Jan 15', 'Wed, Jan 16', 'Thu, Jan 17'])
      expect(
        await within(await screen.findByRole('group', { name: d })).findByRole('button', {
          name: /Trip/,
        }),
      ).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /Trip/ })).toHaveLength(3);
  });
});

describe('Calendar: Month bars and no text selection (2026-12-30)', () => {
  it('a multi-day all-day event is one bar per week row, across its days', async () => {
    calendarServer({ events: [allDay(1, '2030-01-18', '2030-01-22', { title: 'Trip' })] });
    renderAt(MONTH);
    const bars = await screen.findAllByRole('button', { name: 'Trip, all day' });
    expect(bars).toHaveLength(2);
    const [a, b] = bars.map((el) => el.parentElement!);
    // Fri–Sun of the third week row, then Mon–Tue of the fourth
    expect(a!.style.left).toBe(`${(4 / 7) * 100}%`);
    expect(a!.style.width).toBe(`${(3 / 7) * 100}%`);
    expect(b!.style.left).toBe('0%');
    expect(b!.style.width).toBe(`${(2 / 7) * 100}%`);
    expect(bars[0]).toHaveClass('rounded-r-none');
    expect(bars[1]).toHaveClass('rounded-l-none');
    expect(bars[0]!.closest('[data-week-row]')).toHaveAttribute('data-week-row', '2');
    expect(bars[1]!.closest('[data-week-row]')).toHaveAttribute('data-week-row', '3');
  });

  it('the grids select no text; the page selects none while dragging', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { view } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    const grid = view.container.querySelector('[data-calendar-grid]')!;
    expect(grid).toHaveAttribute('data-calendar-surface');
    expect(grid).toHaveClass('select-none');
    fireEvent.pointerDown(ev, { clientX: 250, clientY: 100, button: 0, pointerId: 1 });
    expect(document.body).toHaveAttribute('data-calendar-dragging');
    fireEvent.pointerUp(window, { clientX: 250, clientY: 100, pointerId: 1 });
    expect(document.body).not.toHaveAttribute('data-calendar-dragging');
    const css = readFileSync('src/styles.css', 'utf8');
    expect(css).toMatch(
      /\[data-calendar-surface\],\s*body\[data-calendar-dragging\] \{\s*-webkit-user-select: none;\s*user-select: none;/,
    );
    expect(css).toMatch(
      /:is\(input, textarea, \[contenteditable='true'\]\)[^{]*\{\s*-webkit-user-select: text;/,
    );
  });
});

describe('Calendar: the draft frame follows the panel (2026-12-30)', () => {
  it('a dragged draft stays while the panel is open and follows its times and All day', async () => {
    calendarServer({});
    renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    drag(wed, [250, px(8 * 60)], [250, px(10 * 60)]);
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    const frame = await within(wed).findByTestId('create-draft');
    expect(frame.style.top).toBe(`${px(8 * 60)}px`);
    expect(frame.style.height).toBe(`${px(120)}px`);
    fireEvent.change(within(panel).getByLabelText('End time'), { target: { value: '11:30' } });
    await waitFor(() =>
      expect(within(wed).getByTestId('create-draft').style.height).toBe(`${px(210)}px`),
    );
    fireEvent.change(within(panel).getByLabelText('Start time'), { target: { value: '13:00' } });
    // the start moves the frame and keeps the length
    await waitFor(() =>
      expect(within(wed).getByTestId('create-draft').style.top).toBe(`${px(13 * 60)}px`),
    );
    expect(within(wed).getByTestId('create-draft').style.height).toBe(`${px(210)}px`);
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'All day' }));
    const band = screen.getByRole('region', { name: 'All day' });
    await waitFor(() => expect(within(band).getByTestId('create-draft')).toBeInTheDocument());
    expect(within(wed).queryByTestId('create-draft')).toBeNull();
    // closing removes it
    await userEvent.click(within(panel).getByRole('button', { name: 'Close event' }));
    await waitFor(() => expect(screen.queryByTestId('create-draft')).toBeNull());
  });

  it('saving replaces the draft by the event', async () => {
    const { rows } = calendarServer({});
    const created = sampleEvent({
      id: uuid(5100),
      spaceId: S,
      title: 'Planning',
      startLocal: '2030-01-16T08:00',
      endLocal: '2030-01-16T10:00',
      timezone: ZONE,
    });
    rows.set(created.id, created);
    server.use(http.post(`${API}/api/events`, () => HttpResponse.json(created, { status: 201 })));
    const { router } = renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    drag(wed, [250, px(8 * 60)], [250, px(10 * 60)]);
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(await within(wed).findByTestId('create-draft')).toBeInTheDocument();
    await userEvent.type(within(panel).getByRole('textbox', { name: 'Title' }), 'Planning{Enter}');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${created.id}`),
    );
    await waitFor(() => expect(screen.queryByTestId('create-draft')).toBeNull());
  });

  it('editing an event’s times moves its block live; it stays there until the list refetches', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    await userEvent.click(await block(/^Event 1/));
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    const start = await within(panel).findByLabelText('Start time');
    // the calendar refetch after the PATCH waits for an answer the test releases
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let held = 0;
    server.use(
      http.get(`${API}/api/spaces/${S}/calendar`, async () => {
        held += 1;
        await gate;
      }),
    );
    const tops: string[] = [];
    fireEvent.change(start, { target: { value: '14:00' } });
    await waitFor(() => expect(held).toBeGreaterThan(0));
    for (let i = 0; i < 5; i += 1) {
      tops.push((await block(/^Event 1/)).style.top);
      await new Promise((r) => setTimeout(r, 10));
    }
    release();
    await waitFor(() => expect(within(panel).getByLabelText('Start time')).toHaveValue('2:00 PM'));
    tops.push((await block(/^Event 1/)).style.top);
    expect(new Set(tops)).toEqual(new Set([`${px(14 * 60)}px`]));
  });
});

describe('Calendar: the docked panel (2026-12-30)', () => {
  it('from 1024 px the event panel is docked: no scrim, the calendar stays usable', async () => {
    calendarServer({
      events: [
        occ(1, '2030-01-16T09:00', '2030-01-16T10:00'),
        occ(2, '2030-01-17T09:00', '2030-01-17T10:00'),
      ],
    });
    const { router } = renderAt(WEEK);
    await userEvent.click(await block(/^Event 1/));
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(panel).toHaveAttribute('data-docked-panel');
    expect(panel).toHaveAttribute('aria-modal', 'false');
    expect(screen.queryByTestId('sheet-scrim')).toBeNull();
    // the calendar beside it still opens another event
    await userEvent.click(await block(/^Event 2/));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5002)}`),
    );
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Event details' }), { key: 'Escape' });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar`));
  });

  it('below 1024 px it stays the bottom sheet', async () => {
    mockMatchMedia({ width: 900 });
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    await userEvent.click(await block(/^Event 1/));
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(panel).not.toHaveAttribute('data-docked-panel');
    expect(screen.getByTestId('sheet-scrim')).toBeInTheDocument();
  });
});

describe('Calendar: All day row and Month are interactive (2026-12-30)', () => {
  const panelDates = async () => {
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    return {
      panel,
      start: within(panel).getByLabelText('Start date').getAttribute('data-value'),
      end: within(panel).queryByLabelText('End date')?.getAttribute('data-value') ?? null,
      allDay: (within(panel).getByRole('checkbox', { name: 'All day' }) as HTMLInputElement)
        .checked,
    };
  };

  it('All day row: a click creates a one-day all-day event, a drag a range', async () => {
    calendarServer({});
    const { router } = renderAt(WEEK);
    const thu = await screen.findByRole('list', { name: 'Tasks Thu, Jan 17' });
    await userEvent.pointer({
      keys: '[MouseLeft]',
      target: thu,
      coords: { clientX: 350, clientY: 10 },
    });
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/new`));
    expect(await panelDates()).toMatchObject({ start: '2030-01-17', allDay: true });
    const band = screen.getByRole('region', { name: 'All day' });
    expect(within(band).getByTestId('create-draft').style.gridColumn).toBe('4 / 5');
    // a drag Tue → Thu
    const tue = screen.getByRole('list', { name: 'Tasks Tue, Jan 15' });
    drag(tue, [150, 10], [350, 10]);
    await waitFor(async () =>
      expect(await panelDates()).toMatchObject({
        start: '2030-01-15',
        end: '2030-01-17',
        allDay: true,
      }),
    );
    expect(within(band).getByTestId('create-draft').style.gridColumn).toBe('2 / 5');
  });

  it('All day row: dragging a bar’s end edge resizes it, its start edge too', async () => {
    const { calls } = calendarServer({ events: [allDay(1, '2030-01-15', '2030-01-16')] });
    renderAt(WEEK);
    const bar = await block(/^Event 1\s*,\s*all day/);
    drag(bar.querySelector('[data-resize="end"]')!, [295, 10], [495, 10]);
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startDate: '2030-01-15',
        endDate: '2030-01-18',
      }),
    );
    drag(
      (await block(/^Event 1\s*,\s*all day/)).querySelector('[data-resize="start"]')!,
      [105, 10],
      [5, 10],
    );
    await waitFor(() =>
      expect(calls[1]?.body).toEqual({
        baseVersion: 8,
        startDate: '2030-01-14',
        endDate: '2030-01-18',
      }),
    );
  });

  it('Month: a click on a day creates there; a drag over days creates over the range', async () => {
    monthRects();
    calendarServer({});
    renderAt(MONTH);
    const thu = await screen.findByRole('group', { name: 'Thu, Jan 24' });
    await userEvent.pointer({
      keys: '[MouseLeft]',
      target: thu,
      coords: { clientX: cell(3, 3)[0], clientY: cell(3, 3)[1] },
    });
    expect(await panelDates()).toMatchObject({ start: '2030-01-24', allDay: true });
    expect(await screen.findByTestId('create-draft')).toBeInTheDocument();
    // Mon Jan 21 → Wed Jan 23, then on into the next week row: Tue Jan 29
    drag(screen.getByRole('group', { name: 'Mon, Jan 21' }), cell(3, 0), cell(4, 1));
    await waitFor(async () =>
      expect(await panelDates()).toMatchObject({ start: '2030-01-21', end: '2030-01-29' }),
    );
    // the draft bar spans both week rows
    expect(screen.getAllByTestId('create-draft')).toHaveLength(2);
  });

  it('Month: a click on an event opens it', async () => {
    monthRects();
    calendarServer({ events: [allDay(1, '2030-01-18', '2030-01-18')] });
    const { router } = renderAt(MONTH);
    await userEvent.click(await screen.findByRole('button', { name: 'Event 1, all day' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/calendar/events/${uuid(5001)}`),
    );
  });

  it('Month: a bar moves to another week keeping its length; its end edge resizes it', async () => {
    monthRects();
    const { calls } = calendarServer({ events: [allDay(1, '2030-01-18', '2030-01-19')] });
    renderAt(MONTH);
    const bar = await screen.findByRole('button', { name: 'Event 1, all day' });
    drag(bar, cell(2, 4), cell(3, 4));
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startDate: '2030-01-25',
        endDate: '2030-01-26',
      }),
    );
    const moved = await screen.findByRole('button', { name: 'Event 1, all day' });
    drag(moved.querySelector('[data-resize="end"]')!, cell(3, 5), cell(4, 0));
    await waitFor(() =>
      expect(calls[1]?.body).toEqual({
        baseVersion: 8,
        startDate: '2030-01-25',
        endDate: '2030-01-28',
      }),
    );
  });

  it('Month: a timed event dropped on another day keeps its times; the same day sends nothing', async () => {
    monthRects();
    const { calls } = calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(MONTH);
    const entry = await screen.findByRole('button', { name: /Event 1\s*until 10:00\sAM/ });
    drag(entry, cell(2, 2), [cell(2, 2)[0] + 20, cell(2, 2)[1]]);
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    drag(entry, cell(2, 2), cell(2, 4));
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startLocal: '2030-01-18T09:00',
        endLocal: '2030-01-18T10:00',
      }),
    );
  });

  it('Month: a recurring event asks for the scope', async () => {
    monthRects();
    rruleOf.set(uuid(5001), 'FREQ=WEEKLY;BYDAY=FR');
    const { calls } = calendarServer({
      events: [allDay(1, '2030-01-18', '2030-01-18', { recurring: true })],
    });
    renderAt(MONTH);
    drag(await screen.findByRole('button', { name: 'Event 1, all day' }), cell(2, 4), cell(2, 5));
    const dialog = await screen.findByRole('dialog', { name: 'Change a repeating event' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Only this event' }));
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/events/${uuid(5001)}/occurrences/2030-01-18`,
        body: {
          baseVersion: 7,
          scope: 'this',
          startDate: '2030-01-19',
          endDate: '2030-01-19',
        },
      }),
    );
    rruleOf.delete(uuid(5001));
  });

  it('viewer: no create, move or resize in the All day row or Month', async () => {
    monthRects();
    const viewer = sampleSpaces[2]!.id;
    const { calls } = calendarServer({ events: [allDay(1, '2030-01-18', '2030-01-19')] }, viewer);
    const { router } = renderAt(`/s/${viewer}/calendar?view=month&date=2030-01-16`);
    const bar = await screen.findByRole('button', { name: 'Event 1, all day' });
    expect(bar.querySelector('[data-resize]')).toBeNull();
    drag(bar, cell(2, 4), cell(3, 4));
    const thu = screen.getByRole('group', { name: 'Thu, Jan 24' });
    drag(thu, cell(3, 3), cell(3, 5));
    fireEvent.click(thu, { clientX: cell(3, 3)[0], clientY: cell(3, 3)[1] });
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(router.state.location.pathname).toBe(`/s/${viewer}/calendar`);
    expect(screen.queryByTestId('create-draft')).toBeNull();
  });

  it('touch: a long-press moves a Month bar, a tap opens it, a tap on a day creates', async () => {
    monthRects();
    const { calls } = calendarServer({ events: [allDay(1, '2030-01-18', '2030-01-18')] });
    const { router } = renderAt(MONTH);
    const bar = await screen.findByRole('button', { name: 'Event 1, all day' });
    const touch = { pointerType: 'touch', pointerId: 7, button: 0, isPrimary: true };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    fireEvent.pointerDown(bar, { ...touch, clientX: cell(2, 4)[0], clientY: cell(2, 4)[1] });
    act(() => vi.advanceTimersByTime(450));
    expect(bar).toHaveClass('ring-2');
    fireEvent.pointerMove(window, { ...touch, clientX: cell(2, 6)[0], clientY: cell(2, 6)[1] });
    fireEvent.pointerUp(window, { ...touch, clientX: cell(2, 6)[0], clientY: cell(2, 6)[1] });
    // the click after the long-press is swallowed
    fireEvent.click(bar);
    expect(router.state.location.pathname).toBe(`/s/${S}/calendar`);
    // later, a tap on a day (no long-press) creates there
    act(() => vi.advanceTimersByTime(800));
    const fri = screen.getByRole('group', { name: 'Fri, Jan 25' });
    fireEvent.pointerDown(fri, { ...touch, clientX: cell(3, 4)[0], clientY: cell(3, 4)[1] });
    fireEvent.pointerUp(window, { ...touch, clientX: cell(3, 4)[0], clientY: cell(3, 4)[1] });
    fireEvent.click(fri, { clientX: cell(3, 4)[0], clientY: cell(3, 4)[1] });
    vi.useRealTimers();
    await waitFor(() =>
      expect(calls[0]?.body).toEqual({
        baseVersion: 7,
        startDate: '2030-01-20',
        endDate: '2030-01-20',
      }),
    );
    expect(await panelDates()).toMatchObject({ start: '2030-01-25', allDay: true });
  });
});

describe('Calendar: review fixes (2026-12-30)', () => {
  it('docked panel open: a drag of that event stays at its new place while the PATCH runs', async () => {
    const { calls } = calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')],
    });
    renderAt(WEEK);
    await userEvent.click(await block(/^Event 1/));
    expect(await screen.findByRole('dialog', { name: 'Event details' })).toHaveAttribute(
      'data-docked-panel',
    );
    // the PATCH waits for an answer the test releases
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let held = 0;
    server.use(
      http.patch(`${API}/api/events/:id`, async () => {
        held += 1;
        await gate;
      }),
    );
    drag(await block(/^Event 1/), [250, 100], [250, 148]);
    await waitFor(() => expect(held).toBe(1));
    expect((await block(/^Event 1/)).style.top).toBe(`${px(600)}px`);
    release();
    await waitFor(() => expect(calls).toHaveLength(1));
    expect((await block(/^Event 1/)).style.top).toBe(`${px(600)}px`);
  });

  it('List: a multi-day timed event shows where it continues on each day', async () => {
    mockMatchMedia({ width: 500 });
    calendarServer({ events: [occ(1, '2030-01-15T17:45', '2030-01-16T00:45')] });
    renderAt(`/s/${S}/calendar?view=list&date=2030-01-14`);
    const tue = await screen.findByRole('region', { name: 'Tue, Jan 15' });
    expect(within(tue).getByText('5:45 PM ↦ ends Wed 12:45 AM')).toBeInTheDocument();
    const wed = screen.getByRole('region', { name: 'Wed, Jan 16' });
    expect(within(wed).getByText('from Tue 5:45 PM')).toBeInTheDocument();
  });

  it('viewer: the Week All day row creates, moves and resizes nothing', async () => {
    const viewer = sampleSpaces[2]!.id;
    const { calls } = calendarServer({ events: [allDay(1, '2030-01-15', '2030-01-16')] }, viewer);
    const { router } = renderAt(`/s/${viewer}/calendar?view=week&date=2030-01-16`);
    const bar = await block(/^Event 1\s*,\s*all day/);
    expect(bar.querySelector('[data-resize]')).toBeNull();
    drag(bar, [150, 10], [450, 10]);
    const thu = screen.getByRole('list', { name: 'Tasks Thu, Jan 17' });
    drag(thu, [350, 10], [550, 10]);
    fireEvent.click(thu, { clientX: 350, clientY: 10 });
    // a fixed wait only to check that nothing happens
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toEqual([]);
    expect(router.state.location.pathname).toBe(`/s/${viewer}/calendar`);
    expect(screen.queryByTestId('create-draft')).toBeNull();
  });

  it('a click on empty time keeps its one-hour draft frame while the panel is open', async () => {
    calendarServer({});
    renderAt(WEEK);
    const wed = await screen.findByRole('group', { name: 'Wed, Jan 16' });
    drag(wed, [250, px(14 * 60)], [250, px(14 * 60)]);
    await screen.findByRole('dialog', { name: 'Event details' });
    const frame = await within(wed).findByTestId('create-draft');
    expect(frame.style.top).toBe(`${px(14 * 60)}px`);
    expect(frame.style.height).toBe(`${px(60)}px`);
  });

  it('opening the docked panel scrolls the event into the grid’s view', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T21:00', '2030-01-16T22:00')] });
    const { view } = renderAt(WEEK);
    const ev = await block(/^Event 1/);
    const grid = view.container.querySelector<HTMLElement>(
      '[data-calendar-grid] .overflow-y-auto',
    )!;
    let top = 7 * HOUR_PX;
    grid.style.overflowY = 'auto';
    Object.defineProperty(grid, 'scrollHeight', { configurable: true, get: () => 24 * HOUR_PX });
    Object.defineProperty(grid, 'clientHeight', { configurable: true, get: () => 400 });
    Object.defineProperty(grid, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (v: number) => {
        top = Math.max(0, Math.min(24 * HOUR_PX - 400, v));
      },
    });
    const rect = (t: number, h: number) =>
      ({
        x: 0,
        y: t,
        left: 0,
        top: t,
        width: 100,
        height: h,
        right: 100,
        bottom: t + h,
      }) as DOMRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this === grid) return rect(100, 400);
      if (this.getAttribute('data-event-link'))
        return rect(100 + parseFloat((this as HTMLElement).style.top) - top, px(60));
      return rect(0, 700);
    });
    await userEvent.click(ev);
    await screen.findByRole('dialog', { name: 'Event details' });
    // 21:00 was below the grid's view (07:00 + 400 px): now it is inside
    await waitFor(() => expect(top).toBeGreaterThan(px(21 * 60 + 60) - 400 - 1));
  });

  it('the calendar keeps its elements across the 1024 px switch', async () => {
    const media = mockMatchMedia({ width: 1440 });
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    const { view } = renderAt(WEEK);
    await block(/^Event 1/);
    const grid = view.container.querySelector('[data-calendar-grid]');
    act(() => media.set({ width: 900 }));
    expect(view.container.querySelector('[data-calendar-grid]')).toBe(grid);
  });

  it('completing a task inside the Calendar task dialog updates the calendar task chip', async () => {
    mockMatchMedia({ width: 1280 });
    let task = fullTask(taskEntry(1, { dueDate: '2030-01-16', status: 'todo', done: false }));
    server.use(
      http.get(`${API}/api/spaces/${S}/calendar`, () =>
        HttpResponse.json({ events: [], tasks: [task], projects: [] }),
      ),
      http.get(`${API}/api/tasks/${task.id}`, () => HttpResponse.json(task)),
      http.get(`${API}/api/tasks/${task.id}/links`, () => HttpResponse.json({ items: [] })),
      http.get(`${API}/api/spaces/${S}/members`, () => HttpResponse.json({ members: [] })),
      http.patch(`${API}/api/tasks/${task.id}`, async ({ request }) => {
        const body = (await request.json()) as { status?: string; baseVersion: number };
        const done = body.status === 'done';
        task = {
          ...task,
          status: (body.status as typeof task.status) ?? task.status,
          done,
          version: body.baseVersion + 1,
        };
        return HttpResponse.json(task);
      }),
    );
    renderAt(WEEK);
    const chip = await screen.findByRole('link', { name: 'Task: Task 1' });
    await userEvent.click(chip);
    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Done' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Skip & mark done' }));
    await waitFor(() =>
      expect(
        screen.getByRole('link', { name: 'Task: Task 1, done', hidden: true }),
      ).toBeInTheDocument(),
    );
  });
});

describe('Calendar: Stage 4 improvements', () => {
  it('#11 & #12: docked event panel has open animation state and highlights the edited event', async () => {
    calendarServer({ events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')] });
    renderAt(WEEK);
    const ev = await block(/^Event 1/);
    expect(ev).not.toHaveAttribute('data-editing');
    await userEvent.click(ev);
    const panel = await screen.findByRole('dialog', { name: 'Event details' });
    expect(panel).toHaveAttribute('data-docked-panel', '');
    expect(panel).toHaveAttribute('data-state', 'open');
    await waitFor(() => expect(ev).toHaveAttribute('data-editing', 'true'));
  });

  it('#13: timed and all-day events use background fills distinct from the canvas', async () => {
    calendarServer({
      events: [
        occ(1, '2030-01-16T09:00', '2030-01-16T10:00'),
        allDay(2, '2030-01-16', '2030-01-16'),
      ],
    });
    renderAt(WEEK);
    const timed = await block(/^Event 1/);
    const band = await block(/^Event 2\s*,\s*all day/);
    expect(timed.className).toContain('bg-primary-soft');
    expect(band.className).toContain('bg-primary-soft');
  });

  it('#14: in-progress tasks are visually highlighted on the Calendar', async () => {
    calendarServer({
      tasks: [
        fullTask(taskEntry(1, { dueDate: '2030-01-16', status: 'in_progress' })),
        fullTask(taskEntry(2, { dueDate: '2030-01-16', status: 'todo' })),
      ],
    });
    renderAt(WEEK);
    const active = await screen.findByRole('link', { name: 'Task: Task 1, in progress' });
    const todo = screen.getByRole('link', { name: 'Task: Task 2' });
    expect(active).toHaveAttribute('data-in-progress', 'true');
    expect(active.className).toContain('bg-accent-soft');
    expect(todo).not.toHaveAttribute('data-in-progress');
  });

  it('#20: All day strip limits rows to 3 + expander (+N) and collapses back with ^', async () => {
    calendarServer({
      tasks: [
        fullTask(taskEntry(1, { dueDate: '2030-01-16' })),
        fullTask(taskEntry(2, { dueDate: '2030-01-16' })),
        fullTask(taskEntry(3, { dueDate: '2030-01-16' })),
        fullTask(taskEntry(4, { dueDate: '2030-01-16' })),
        fullTask(taskEntry(5, { dueDate: '2030-01-16' })),
      ],
    });
    renderAt(WEEK);
    await screen.findByRole('link', { name: 'Task: Task 1' });
    expect(screen.getByRole('link', { name: 'Task: Task 3' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Task: Task 4' })).toBeNull();
    const expand = screen.getByRole('button', { name: 'Show 2 more all-day items' });
    expect(expand).toHaveTextContent('+2');
    await userEvent.click(expand);
    expect(screen.getByRole('link', { name: 'Task: Task 4' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Task: Task 5' })).toBeInTheDocument();
    const collapse = screen.getByRole('button', { name: 'Collapse all-day strip' });
    await userEvent.click(collapse);
    expect(screen.queryByRole('link', { name: 'Task: Task 4' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Show 2 more all-day items' })).toBeInTheDocument();
  });

  it('#21 & #22: Calendar Filters dialog filters events-only / tasks-only and has bottom padding', async () => {
    calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')],
      tasks: [fullTask(taskEntry(1, { dueDate: '2030-01-16' }))],
    });
    renderAt(WEEK);
    await block(/^Event 1/);
    expect(screen.getByRole('link', { name: 'Task: Task 1' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Filters' }));
    const dialog = await screen.findByRole('dialog', { name: 'Filters' });
    const showResults = within(dialog).getByRole('button', { name: 'Show results' });
    expect(showResults.parentElement?.className).toContain('pb-4');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Events only' }));
    await userEvent.click(showResults);
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Task: Task 1' })).toBeNull());
    expect(await block(/^Event 1/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /Filters/ }));
    const dialog2 = await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(dialog2).getByRole('button', { name: 'Tasks only' }));
    await userEvent.click(within(dialog2).getByRole('button', { name: 'Show results' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Event 1/ })).toBeNull());
    expect(screen.getByRole('link', { name: 'Task: Task 1' })).toBeInTheDocument();
  });

  it('(66) Jump to date picker jumps directly to an arbitrary date', async () => {
    calendarServer({ events: [] });
    renderAt(WEEK);
    expect(await screen.findByRole('heading', { name: /January\s+2030/ })).toBeInTheDocument();

    const jump = screen.getByRole('textbox', { name: 'Jump to date' });
    await userEvent.clear(jump);
    await userEvent.type(jump, '2031-08-15{Enter}');

    expect(await screen.findByRole('heading', { name: /August\s+2031/ })).toBeInTheDocument();
  });

  it('(65) respects ISO + 24h, MDY + 12h, and DMY + 24h preferences on time axis and event cards', async () => {
    calendarServer({
      events: [occ(1, '2030-01-16T09:00', '2030-01-16T10:00')],
    });

    setDateTimeFormat({ dateFormat: 'iso', timeFormat: '24h' });
    renderAt(WEEK);
    expect(
      await screen.findByRole('button', { name: /^Event 1,\s*09:00\s*–\s*10:00/ }),
    ).toBeInTheDocument();
    expect(screen.getByText('13:00')).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Wed, 2030-01-16' })).toBeInTheDocument();

    act(() => setDateTimeFormat({ dateFormat: 'dmy', timeFormat: '24h' }));
    expect(
      await screen.findByRole('button', { name: /^Event 1,\s*09:00\s*–\s*10:00/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Wed, 16 Jan' })).toBeInTheDocument();

    act(() => setDateTimeFormat({ dateFormat: 'mdy', timeFormat: '12h' }));
    expect(
      await screen.findByRole('button', { name: /^Event 1,\s*9:00\s+AM\s*–\s*10:00\s+AM/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Wed, Jan 16' })).toBeInTheDocument();
  });
});
