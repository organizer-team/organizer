import type { CalendarEvent, CalendarResponse, Occurrence } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { EventPanelRoute, TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { deviceTimeZone } from '../lib/dates.ts';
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
      await screen.findByRole('heading', { level: 1, name: 'January 2030' }),
    ).toBeInTheDocument();
  });

  it('header (Calendar.dc.html): the month as the title, "Week N" beside it', async () => {
    calendarServer({});
    renderAt(`/s/${S}/calendar?date=2026-12-22&view=week`);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'December 2026' }),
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
    const a = await block(/^Event 1,\s*9:00 AM\s*–\s*10:00 AM/);
    const b = await block(/^Event 2,\s*9:30 AM\s*–\s*11:00 AM/);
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
    expect(screen.queryByRole('button', { name: 'Filters' })).toBeNull();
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
    expect(within(panel).getByLabelText('Start time')).toHaveValue('08:00');
    expect(within(panel).getByLabelText('End time')).toHaveValue('10:00');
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
    const before = parseFloat(ev.style.top);
    hold(500);
    expect(grid.scrollTop).toBeGreaterThan(0);
    expect(parseFloat(ev.style.top)).toBeGreaterThan(before);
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
    expect(within(panel).getByLabelText('Start time')).toHaveValue('08:00');
    expect(within(panel).getByLabelText('End time')).toHaveValue('09:00');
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
    expect(within(panel).getByLabelText('Start time')).toHaveValue('08:00');
    expect(within(panel).getByLabelText('End time')).toHaveValue('10:00');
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
