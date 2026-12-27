import type {
  AgendaDeadline,
  AgendaEvent,
  AgendaResponse,
  AgendaRoutineCompletion,
  AgendaTask,
} from '@organizer/shared';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { agendaPrefsKey } from '../api/agenda.ts';
import { EventPanelRoute, TaskPanelRoute } from '../components/task/PanelLayout.tsx';
import { fakeApi, personalSpace, sampleMe, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { toInstant } from '../lib/time.ts';
import { API, server, testApi } from '../test/msw.ts';
import { fullTask, project, taskEntry, uuid } from '../test/para-fixtures.ts';
import { mockMatchMedia } from '../test-media.ts';
import { AgendaPage, endsInText } from './AgendaPage.tsx';

const S = personalSpace.id;
const at = (local: string) => toInstant(local).toISOString();

export function agendaTask(n: number, over: Partial<AgendaTask> = {}): AgendaTask {
  return {
    kind: 'task',
    id: uuid(3000 + n),
    title: `Task ${n}`,
    status: 'todo',
    done: false,
    dueDate: '2026-12-25',
    completedAt: null,
    completedBy: null,
    isRoutine: false,
    assignee: null,
    version: 1,
    links: [],
    ...over,
  };
}

export function agendaEvent(
  n: number,
  start: string,
  end: string,
  over: Partial<AgendaEvent> = {},
): AgendaEvent {
  return {
    kind: 'event',
    id: uuid(5000 + n),
    key: start,
    title: `Event ${n}`,
    startsAt: at(start),
    endsAt: at(end),
    allDay: false,
    timezone: 'UTC',
    recurring: false,
    modified: false,
    location: null,
    ended: false,
    dayIndex: 1,
    dayCount: 1,
    links: [],
    ...over,
  };
}

const completion = (n: number, time: string): AgendaRoutineCompletion => ({
  kind: 'routine_completion',
  id: uuid(6000 + n),
  taskId: uuid(3000 + n),
  title: `Routine ${n}`,
  done: true,
  isRoutine: true,
  completedAt: at(time),
  completedBy: sampleMe.id,
  dueDate: '2026-12-25',
  links: [],
});

const deadline = (n: number, date: string): AgendaDeadline => ({
  kind: 'project_deadline',
  id: uuid(1000 + n),
  title: `Project ${n}`,
  deadline: date,
  status: 'active',
  links: [],
});

const empty: AgendaResponse = {
  now: [],
  overdue: [],
  overdueTotal: 0,
  today: [],
  tomorrow: [],
  truncated: { today: false, tomorrow: false },
};

function agendaServer(answer: () => AgendaResponse, spaceId = S) {
  const queries: URLSearchParams[] = [];
  const writes: { method: string; path: string; body: unknown }[] = [];
  server.use(
    http.get(`${API}/api/spaces/${spaceId}/agenda`, ({ request }) => {
      queries.push(new URL(request.url).searchParams);
      return HttpResponse.json(answer());
    }),
    http.get(`${API}/api/spaces/${spaceId}/members`, () =>
      HttpResponse.json({
        members: [
          {
            userId: sampleMe.id,
            name: 'Alex Morgan',
            email: 'a@x.test',
            avatarUrl: null,
            role: 'owner',
          },
          { userId: uuid(77), name: 'Sam Lee', email: 's@x.test', avatarUrl: null, role: 'editor' },
        ],
      }),
    ),
    http.get(`${API}/api/spaces/${spaceId}/projects`, () =>
      HttpResponse.json({
        items: [project(1, { title: 'Garden' })],
        nextCursor: null,
      }),
    ),
    http.get(`${API}/api/spaces/${spaceId}/areas`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.patch(`${API}/api/tasks/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push({ method: 'PATCH', path: `/api/tasks/${String(params.id)}`, body });
      return HttpResponse.json(
        fullTask(taskEntry(1, { id: String(params.id) }), {
          status: body.status as 'done',
          done: body.status === 'done',
          version: Number(body.baseVersion) + 1,
        }),
      );
    }),
  );
  return { queries, writes };
}

function renderAgenda(spaceId = S, width = 1440) {
  mockMatchMedia({ width });
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const qc = seededQueryClient();
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/agenda',
        element: <AgendaPage />,
        children: [
          { path: 'tasks/:taskId', element: <TaskPanelRoute /> },
          { path: 'events/:eventId', element: <EventPanelRoute /> },
        ],
      },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [`/s/${spaceId}/agenda`] },
  );
  render(
    <AppProviders api={api} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router, qc };
}

const section = (name: string) => screen.findByRole('region', { name });
const rowTexts = (el: HTMLElement) =>
  within(el)
    .getAllByRole('listitem')
    .map((li) => li.textContent ?? '');

afterEach(() => {
  vi.useRealTimers();
});

describe('Agenda', () => {
  it('shows the sections in the server order; Now repeats the current event in Today', async () => {
    const meeting = agendaEvent(1, '2026-12-25T09:00', '2026-12-25T10:00');
    const breakfast = agendaEvent(2, '2026-12-25T07:00', '2026-12-25T07:30', { ended: true });
    const holiday = agendaEvent(3, '2026-12-25', '2026-12-26', {
      allDay: true,
      key: '2026-12-25',
      startDate: '2026-12-25',
      endDate: '2026-12-25',
      title: 'Christmas',
    });
    agendaServer(() => ({
      ...empty,
      now: [meeting],
      today: [
        holiday,
        deadline(1, '2026-12-25'),
        breakfast,
        agendaTask(1, { done: true, status: 'done', completedAt: at('2026-12-25T08:00') }),
        completion(2, '2026-12-25T08:30'),
        meeting,
        agendaTask(3, { title: 'Open task' }),
      ],
      tomorrow: [agendaTask(4, { dueDate: '2026-12-26', title: 'Tomorrow task' })],
    }));
    renderAgenda();
    const now = await section('Now');
    expect(within(now).getByRole('link', { name: 'Open Event 1' })).toBeInTheDocument();
    const today = await section('Today');
    const rows = rowTexts(today);
    expect(rows.map((r) => r.replace(/\s+/g, ' '))).toEqual([
      expect.stringContaining('Christmas'),
      expect.stringContaining('Deadline: Project 1'),
      expect.stringContaining('Event 2'),
      expect.stringContaining('Task 1'),
      expect.stringContaining('Routine 2'),
      expect.stringContaining('Event 1'),
      expect.stringContaining('Open task'),
    ]);
    expect(rows[0]).toContain('All day');
    expect(rows[2]).toContain('7:00 AM – 7:30 AM');
    // the past event is muted, the done task struck through, the completion has its time
    expect(within(today).getByRole('link', { name: 'Event 2' }).closest('li')).toHaveAttribute(
      'data-ended',
      'true',
    );
    expect(within(today).getByRole('link', { name: 'Task 1' })).toHaveClass('line-through');
    expect(within(today).getByRole('checkbox', { name: 'Done: Task 1' })).toBeChecked();
    expect(rows[4]).toContain('8:30 AM');
    expect(within(today).getByRole('link', { name: 'Routine 2' })).toHaveClass('line-through');
    // Now duplicates the current event: it is in both sections (Now links it through "Open")
    expect(within(today).getByRole('link', { name: 'Event 1' })).toBeInTheDocument();
    expect(within(await section('Now')).getByText('Event 1')).toBeInTheDocument();
    expect(rowTexts(await section('Tomorrow'))).toEqual([expect.stringContaining('Tomorrow task')]);
  });

  it('Overdue shows up to 50 with "N more" from the total', async () => {
    const overdue = Array.from({ length: 50 }, (_, i) =>
      agendaTask(100 + i, { dueDate: '2026-12-01', title: `Late ${i}` }),
    );
    agendaServer(() => ({ ...empty, overdue, overdueTotal: 73 }));
    renderAgenda();
    const sec = await section('Overdue');
    expect(within(sec).getAllByRole('listitem')).toHaveLength(50);
    expect(within(sec).getByRole('heading')).toHaveTextContent('Overdue 73');
    expect(within(sec).getByRole('link', { name: '23 more' })).toBeInTheDocument();
  });

  it('empty: the empty text and the quick add for today', async () => {
    agendaServer(() => empty);
    renderAgenda();
    expect(await screen.findByText('Nothing planned for today.')).toBeInTheDocument();
    expect(screen.getByLabelText('Add task for today')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open Calendar' })).toHaveAttribute(
      'href',
      `/s/${S}/calendar`,
    );
  });

  it('sends the device zone; filters change the request and are stored per device', async () => {
    const { queries } = agendaServer(() => empty);
    renderAgenda();
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    expect(queries[0]!.get('tz')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(queries[0]!.get('assignees')).toBeNull();
    const panel = screen.getByRole('complementary', { name: 'Filters' });
    await userEvent.click(within(panel).getByRole('radio', { name: 'Me' }));
    await waitFor(() => expect(queries.at(-1)!.get('assignees')).toBe('me'));
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Sam Lee' }));
    await waitFor(() => expect(queries.at(-1)!.get('assignees')).toBe(uuid(77)));
    await userEvent.click(await screen.findByRole('button', { name: 'Select all projects' }));
    await waitFor(() => expect(queries.at(-1)!.get('links')).toBe(uuid(1001)));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Show Tomorrow' }));
    await waitFor(() => expect(queries.at(-1)!.get('showTomorrow')).toBe('false'));
    expect(JSON.parse(localStorage.getItem(agendaPrefsKey(S)) ?? '{}')).toEqual({
      people: { kind: 'members', ids: [uuid(77)] },
      links: [uuid(1001)],
      showTomorrow: false,
    });
  });

  it('stored filters are used on the next visit; Tomorrow hidden when off', async () => {
    localStorage.setItem(
      agendaPrefsKey(S),
      JSON.stringify({ people: { kind: 'me' }, links: null, showTomorrow: false }),
    );
    const { queries } = agendaServer(() => ({
      ...empty,
      today: [agendaTask(1)],
    }));
    renderAgenda();
    await section('Today');
    expect(queries[0]!.get('assignees')).toBe('me');
    expect(queries[0]!.get('showTomorrow')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Tomorrow' })).toBeNull();
    expect(screen.getByRole('radio', { name: 'Me' })).toBeChecked();
  });

  it('below 1280 px the filters open in an overlay from the Filters button; Esc closes it', async () => {
    localStorage.setItem(
      agendaPrefsKey(S),
      JSON.stringify({ people: { kind: 'me' }, links: null, showTomorrow: true }),
    );
    const { queries } = agendaServer(() => empty);
    const panelLoads: string[] = [];
    server.events.on('request:start', ({ request }) => {
      const m = /\/(members|projects|areas)$/.exec(new URL(request.url).pathname);
      if (m) panelLoads.push(m[1]!);
    });
    renderAgenda(S, 1024);
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    expect(screen.queryByRole('complementary', { name: 'Filters' })).toBeNull();
    // the closed overlay loads nothing
    expect(panelLoads).toEqual([]);
    const button = screen.getByRole('button', { name: /^Filters/ });
    expect(button).toHaveTextContent('1');
    await userEvent.click(button);
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    expect(within(sheet).getByRole('radio', { name: 'Me' })).toBeChecked();
    await waitFor(() => expect(panelLoads).toContain('members'));
    server.events.removeAllListeners('request:start');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(queries.at(-1)!.get('assignees')).toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull());
    expect(button).toHaveFocus();
  });

  it('the NOW card shows the current event, the time left and an Open action', async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date(2026, 11, 25, 9, 30, 0));
    const meeting = agendaEvent(1, '2026-12-25T09:00', '2026-12-25T10:00', {
      location: 'Room 4',
    });
    agendaServer(() => ({ ...empty, now: [meeting], today: [meeting] }));
    const { router } = renderAgenda();
    const now = await section('Now');
    expect(within(now).getByRole('heading')).toHaveTextContent('Now · 9:30 AM');
    expect(now).toHaveTextContent('9:00 AM – 10:00 AM · ends in 30 min · Room 4');
    // one link per card: the title is plain text, "Open" opens the event
    expect(within(now).getAllByRole('link')).toHaveLength(1);
    expect(within(now).getByText('Event 1').closest('a')).toBeNull();
    await userEvent.click(within(now).getByRole('link', { name: 'Open Event 1' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/agenda/events/${meeting.id}`),
    );
  });

  it('endsInText rounds up to the minute and shows hours', () => {
    const t = Date.parse('2026-12-25T10:00:00Z');
    expect(endsInText('2026-12-25T10:30:00Z', t)).toBe('ends in 30 min');
    expect(endsInText('2026-12-25T10:00:20Z', t)).toBe('ends in 1 min');
    expect(endsInText('2026-12-25T11:05:00Z', t)).toBe('ends in 1 h 5 min');
    expect(endsInText('2026-12-25T12:00:00Z', t)).toBe('ends in 2 h');
  });

  it('re-queries at the device midnight', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 0));
    const { queries } = agendaServer(() => empty);
    renderAgenda();
    await waitFor(() => expect(queries.length).toBe(1));
    await act(async () => {
      vi.advanceTimersByTime(61_000);
    });
    await waitFor(() => expect(queries.length).toBe(2));
    expect(screen.getByText('Dec 26')).toBeInTheDocument();
  });

  it('re-queries when the next timed event of today ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0));
    const { queries } = agendaServer(() => ({
      ...empty,
      today: [agendaEvent(1, '2026-12-25T09:30', '2026-12-25T10:30')],
    }));
    renderAgenda();
    await waitFor(() => expect(queries.length).toBe(1));
    await act(async () => {
      vi.advanceTimersByTime(29 * 60_000);
    });
    expect(queries.length).toBe(1);
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    await waitFor(() => expect(queries.length).toBe(2));
  });

  it('re-queries when the next timed event of today starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 11, 25, 10, 0, 0));
    const { queries } = agendaServer(() => ({
      ...empty,
      today: [agendaEvent(1, '2026-12-25T10:30', '2026-12-25T12:00')],
    }));
    renderAgenda();
    await waitFor(() => expect(queries.length).toBe(1));
    await act(async () => {
      vi.advanceTimersByTime(29 * 60_000);
    });
    expect(queries.length).toBe(1);
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    await waitFor(() => expect(queries.length).toBe(2));
  });

  it('a task checkbox completes at once with Undo', async () => {
    let done = false;
    const { writes } = agendaServer(() => ({
      ...empty,
      today: [agendaTask(1, { done, status: done ? 'done' : 'todo', version: 3 })],
    }));
    server.use(
      http.get(`${API}/api/tasks/${uuid(3001)}`, () =>
        HttpResponse.json(fullTask(taskEntry(1, { title: 'Task 1' }), { version: 3 })),
      ),
    );
    renderAgenda();
    const box = await screen.findByRole('checkbox', { name: 'Done: Task 1' });
    await userEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    await waitFor(() =>
      expect(writes[0]).toEqual({
        method: 'PATCH',
        path: `/api/tasks/${uuid(3001)}`,
        body: { baseVersion: 3, status: 'done' },
      }),
    );
    done = true;
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(writes[1]).toEqual({
        method: 'PATCH',
        path: `/api/tasks/${uuid(3001)}`,
        body: { baseVersion: 4, status: 'todo' },
      }),
    );
  });

  it('a routine row completes through …/complete', async () => {
    const posts: unknown[] = [];
    agendaServer(() => ({
      ...empty,
      today: [agendaTask(1, { isRoutine: true, version: 2 })],
    }));
    const routine = fullTask(taskEntry(1, { title: 'Task 1' }), {
      version: 2,
      repeatRule: 'FREQ=DAILY',
      repeatMode: 'by_schedule',
      dueDate: '2026-12-25',
    });
    server.use(
      http.get(`${API}/api/tasks/${uuid(3001)}`, () => HttpResponse.json(routine)),
      http.post(`${API}/api/tasks/${uuid(3001)}/complete`, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ task: { ...routine, version: 3 }, completion: null });
      }),
    );
    renderAgenda();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    await waitFor(() => expect(posts).toEqual([expect.objectContaining({ baseVersion: 2 })]));
  });

  it('rows open the task and event panels under /agenda', async () => {
    agendaServer(() => ({
      ...empty,
      today: [agendaEvent(1, '2026-12-25T09:00', '2026-12-25T10:00'), agendaTask(2)],
    }));
    server.use(
      http.get(`${API}/api/events/${uuid(5001)}`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [{ id: uuid(5001), status: 'trashed', type: 'event', title: 'Gone', spaceId: S }],
        }),
      ),
    );
    const { router } = renderAgenda();
    await userEvent.click(await screen.findByRole('link', { name: 'Event 1' }));
    expect(router.state.location.pathname).toBe(`/s/${S}/agenda/events/${uuid(5001)}`);
    expect(await screen.findByText('This item is in the trash')).toBeInTheDocument();
  });

  it('viewer: no checkbox, no quick add, no New event', async () => {
    const viewerSpace = sampleSpaces[2]!.id;
    agendaServer(() => ({ ...empty, today: [agendaTask(1)] }), viewerSpace);
    renderAgenda(viewerSpace);
    await section('Today');
    expect(screen.queryByRole('checkbox', { name: 'Done: Task 1' })).toBeNull();
    expect(screen.queryByLabelText('Add task for today')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New event' })).toBeNull();
  });
});
