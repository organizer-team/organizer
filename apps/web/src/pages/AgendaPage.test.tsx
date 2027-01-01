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
import { todayLocal } from '../lib/dates.ts';
import { addDays, toInstant } from '../lib/time.ts';
import { quickDueDates } from '../components/ui/date-picker.tsx';
import { API, server, testApi } from '../test/msw.ts';
import { fullTask, project, taskEntry, uuid } from '../test/para-fixtures.ts';
import { mockMatchMedia } from '../test-media.ts';
import {
  AgendaPage,
  endsInText,
  headingDate,
  locationOf,
  longDate,
  shortDate,
  withNowLine,
} from './AgendaPage.tsx';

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
    home: 'inbox',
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
    home: 'inbox',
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
  home: 'inbox',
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
    http.get(`${API}/api/spaces/${spaceId}/members`, ({ request }) =>
      new URL(request.url).searchParams.get('former') === 'true'
        ? HttpResponse.json({
            members: [
              {
                userId: uuid(88),
                name: 'Jan de Vries',
                email: 'j@x.test',
                avatarUrl: null,
                leftAt: '2026-12-01T00:00:00Z',
              },
            ],
          })
        : HttpResponse.json({
            members: [
              {
                userId: sampleMe.id,
                name: 'Alex Morgan',
                email: 'a@x.test',
                avatarUrl: null,
                role: 'owner',
              },
              {
                userId: uuid(77),
                name: 'Sam Lee',
                email: 's@x.test',
                avatarUrl: null,
                role: 'editor',
              },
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
          ...(body.status !== undefined
            ? { status: body.status as 'done', done: body.status === 'done' }
            : {}),
          ...(body.dueDate !== undefined ? { dueDate: body.dueDate as string | null } : {}),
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
    .filter((li) => !li.hasAttribute('data-now-line'))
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
        agendaTask(1, {
          done: true,
          status: 'done',
          completedAt: at('2026-12-25T08:00'),
          completedBy: sampleMe.id,
        }),
        completion(2, '2026-12-25T08:30'),
        meeting,
        agendaTask(3, { title: 'Open task' }),
      ],
      tomorrow: [agendaTask(4, { dueDate: '2026-12-26', title: 'Tomorrow task' })],
    }));
    renderAgenda();
    const now = await section('Now');
    expect(within(now).getByRole('link', { name: 'Event 1' })).toBeInTheDocument();
    const today = await section('Today');
    const rows = rowTexts(today);
    expect(rows.map((r) => r.replace(/\s+/g, ' '))).toEqual([
      expect.stringContaining('Christmas'),
      expect.stringContaining('Project 1'),
      expect.stringContaining('Event 2'),
      expect.stringContaining('Task 1'),
      expect.stringContaining('Routine 2'),
      expect.stringContaining('Event 1'),
      expect.stringContaining('Open task'),
    ]);
    expect(rows[0]).toContain('All day');
    expect(rows[1]).toContain('Project deadline');
    expect(rows[2]).toContain('07:00–07:30');
    expect(rows[2]).toContain('Ended · Inbox');
    // the past event is muted, the done task struck through, the completion has its time
    expect(within(today).getByRole('link', { name: 'Event 2' }).closest('li')).toHaveAttribute(
      'data-ended',
      'true',
    );
    expect(within(today).getByRole('link', { name: 'Task 1' })).toHaveClass('line-through');
    expect(within(today).getByRole('checkbox', { name: 'Done: Task 1' })).toBeChecked();
    expect(rows[3]).toContain('08:00');
    expect(rows[3]).toContain('Done by you · Inbox');
    expect(rows[3]).not.toContain('Done 08:00');
    expect(rows[4]).toContain('08:30');
    expect(rows[4]).toContain('Done by you');
    expect(rows[4]).not.toContain('Done 08:30');
    expect(within(today).getByRole('link', { name: 'Routine 2' })).toHaveClass('line-through');
    // Now duplicates the current event: it is in both sections
    expect(within(today).getByRole('link', { name: 'Event 1' })).toBeInTheDocument();
    expect(within(await section('Now')).getByText('Event 1')).toBeInTheDocument();
    expect(rowTexts(await section('Tomorrow'))).toEqual([expect.stringContaining('Tomorrow task')]);
  });

  it('narrow: task rows take two lines (title, then date and markers); the Now card is one tap target', async () => {
    const meeting = agendaEvent(1, '2026-12-25T09:00', '2026-12-25T10:00');
    agendaServer(() => ({
      ...empty,
      now: [meeting],
      overdue: [agendaTask(1, { dueDate: '2026-12-01', title: 'Late task', isRoutine: true })],
      overdueTotal: 1,
    }));
    renderAgenda(S, 390);
    const overdue = await section('Overdue');
    const title = within(overdue).getByRole('link', { name: 'Late task' });
    const row = title.closest('li')!;
    // two lines below the list's 36 rem (a container query; jsdom checks the structure)
    expect(row.closest('ul')).toHaveClass('@container/list');
    expect(row.className).toContain("[grid-template-areas:'lead_main'_'._line2']");
    expect(title).toHaveClass('line-clamp-2');
    const line2 = row.querySelector('[data-part="line2"]') as HTMLElement;
    expect(within(line2).getByText(/1 Dec/)).toBeInTheDocument();
    expect(within(line2).getByRole('img', { name: 'Repeats' })).toBeInTheDocument();
    expect(within(line2).getByRole('link', { name: /^In Inbox/ })).toBeInTheDocument();
    // the Now card: the event's link is the stretched target of the whole card
    const now = await section('Now');
    const link = within(now).getByRole('link', { name: 'Event 1' });
    expect(link.className).toContain('after:absolute');
    expect(link.closest('li')).toHaveClass('relative');
  });

  it('narrow: no empty second line; a 44 px hit area around the checkbox', async () => {
    agendaServer(() => ({
      ...empty,
      today: [agendaTask(1, { title: 'Plain task', dueDate: null, home: 'tasks' })],
    }));
    renderAgenda(S, 390);
    const today = await section('Today');
    const row = within(today).getByRole('link', { name: 'Plain task' }).closest('li')!;
    expect(row.querySelector('[data-part="line2"]')).toBeNull();
    const area = within(row).getByRole('checkbox').closest('label');
    expect(area).toHaveClass('-m-[13px]', 'p-[13px]');
  });

  it('event rows take two lines (time and title, then the meta under the title)', async () => {
    const ended = agendaEvent(2, '2026-12-25T07:00', '2026-12-25T07:30', {
      ended: true,
      recurring: true,
      title: 'work on the long quarterly planning document',
    });
    const plain = agendaEvent(3, '2026-12-25T07:00', '2026-12-25T07:30', {
      title: 'Plain event',
      home: 'calendar',
    });
    agendaServer(() => ({ ...empty, today: [ended, plain] }));
    renderAgenda(S, 390);
    const today = await section('Today');
    const title = within(today).getByRole('link', { name: ended.title });
    const row = title.closest('li')!;
    expect(row.className).toContain("[grid-template-areas:'time_lead_main'_'._._line2']");
    expect(title).toHaveClass('line-clamp-2');
    // line 1: the time first, then the marker and the title; line 2 under the title
    const time = row.querySelector('[data-part="time"]') as HTMLElement;
    expect(time.parentElement).toBe(row);
    expect(time).toHaveTextContent('07:00–07:30');
    const line2 = row.querySelector('[data-part="line2"]') as HTMLElement;
    expect(line2.parentElement).toBe(row);
    expect(line2).toHaveClass('[grid-area:line2]');
    expect(line2).toHaveTextContent('Ended · Inbox');
    expect(within(line2).getByRole('img', { name: 'Repeats' })).toBeInTheDocument();
    expect(within(line2).queryByText('07:00–07:30')).toBeNull();
    // no empty second line
    const plainRow = within(today).getByRole('link', { name: 'Plain event' }).closest('li')!;
    expect(plainRow.querySelector('[data-part="line2"]')).toBeNull();
  });

  it('event rows are one line on a wide list', async () => {
    const ended = agendaEvent(2, '2026-12-25T07:00', '2026-12-25T07:30', { ended: true });
    agendaServer(() => ({ ...empty, today: [ended] }));
    renderAgenda();
    const today = await section('Today');
    const title = within(today).getByRole('link', { name: 'Event 2' });
    const row = title.closest('li')!;
    // one line from 36 rem: line 2's parts are the row's own cells (display: contents)
    expect(row.className).toContain(
      "@min-[36rem]/list:[grid-template-areas:'time_lead_main_extra_meta']",
    );
    expect(title).toHaveClass('@min-[36rem]/list:line-clamp-1');
    expect(row.querySelector('[data-part="line2"]')).toHaveClass('@min-[36rem]/list:contents');
    expect(row.querySelector('[data-part="meta"]')).toHaveTextContent('Ended · Inbox');
  });

  it('Overdue shows up to 50 with "N more" from the total', async () => {
    const overdue = Array.from({ length: 50 }, (_, i) =>
      agendaTask(100 + i, { dueDate: '2026-12-01', title: `Late ${i}` }),
    );
    agendaServer(() => ({ ...empty, overdue, overdueTotal: 73 }));
    renderAgenda();
    const sec = await section('Overdue');
    expect(within(sec).getAllByRole('listitem')).toHaveLength(50);
    expect(within(sec).getByRole('heading')).toHaveTextContent(/^Overdue$/);
    expect(within(sec).getAllByRole('listitem')[0]).toHaveTextContent('1 Dec');
    expect(within(sec).getByRole('link', { name: '23 more' })).toBeInTheDocument();
  });

  it('empty: the empty text and the quick add for today', async () => {
    agendaServer(() => empty);
    renderAgenda();
    expect(await screen.findByText('Nothing planned for today.')).toBeInTheDocument();
    // no quick add, no New event: only Open Calendar in the header (and the footer link)
    expect(screen.queryByLabelText('Add task for today')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New event' })).toBeNull();
    for (const l of screen.getAllByRole('link', { name: 'Open Calendar' }))
      expect(l).toHaveAttribute('href', `/s/${S}/calendar`);
    expect(screen.getByText(/That’s everything up to tomorrow\./)).toBeInTheDocument();
  });

  it('sends the device zone; each filter control changes the request and is stored', async () => {
    const { queries } = agendaServer(() => empty);
    renderAgenda();
    await waitFor(() => expect(queries.length).toBeGreaterThan(0));
    const q0 = queries[0]!;
    expect(q0.get('tz')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    for (const k of ['types', 'assignees', 'links', 'showDone', 'showPast', 'showTomorrow'])
      expect(q0.get(k)).toBeNull();
    const panel = screen.getByRole('complementary', { name: 'Filters' });
    const last = () => queries.at(-1)!;
    // Show chips: multi, at least one stays on
    await userEvent.click(within(panel).getByRole('button', { name: /Events/ }));
    await waitFor(() => expect(last().get('types')).toBe('tasks,deadlines'));
    await userEvent.click(within(panel).getByRole('button', { name: /Project deadlines/ }));
    await waitFor(() => expect(last().get('types')).toBe('tasks'));
    expect(within(panel).getByRole('button', { name: /Tasks/ })).toBeDisabled();
    await userEvent.click(within(panel).getByRole('button', { name: /Events/ }));
    await waitFor(() => expect(last().get('types')).toBe('tasks,events'));
    // Tasks assigned to: Me first, the members, Unassigned, former members
    await within(panel).findByRole('checkbox', { name: 'Jan de Vries · former' });
    await within(panel).findByRole('checkbox', { name: 'Sam Lee' });
    const names = within(panel)
      .getAllByRole('checkbox')
      .slice(0, 4)
      .map((b) => b.closest('label')?.textContent);
    expect(names).toEqual(['Me', 'Sam Lee', 'Unassigned', 'Jan de Vries · former']);
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Sam Lee' }));
    await waitFor(() => expect(last().get('assignees')).toBe(`me,unassigned,${uuid(88)}`));
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Sam Lee' }));
    await waitFor(() => expect(last().get('assignees')).toBeNull());
    // Projects & areas: the dropdown
    await userEvent.click(within(panel).getByRole('button', { name: 'Projects and areas: All' }));
    await userEvent.click(await within(panel).findByRole('checkbox', { name: 'Garden' }));
    await waitFor(() => expect(last().get('links')).toBe(uuid(1001)));
    expect(
      within(panel).getByRole('button', { name: 'Projects and areas: Garden' }),
    ).toBeInTheDocument();
    // the three checkboxes
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Show done tasks' }));
    await waitFor(() => expect(last().get('showDone')).toBe('false'));
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Show past events' }));
    await waitFor(() => expect(last().get('showPast')).toBe('false'));
    await userEvent.click(within(panel).getByRole('checkbox', { name: 'Show tomorrow' }));
    await waitFor(() => expect(last().get('showTomorrow')).toBe('false'));
    expect(JSON.parse(localStorage.getItem(agendaPrefsKey(S)) ?? '{}')).toEqual({
      kinds: { tasks: true, events: true, deadlines: false },
      assignees: null,
      links: [uuid(1001)],
      showDone: false,
      showPast: false,
      showTomorrow: false,
    });
    // Reset
    await userEvent.click(within(panel).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(last().get('types')).toBeNull());
    expect(last().get('showDone')).toBeNull();
  });

  it('stored filters are used on the next visit (the old People value too); Tomorrow hidden when off', async () => {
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
    expect(await screen.findByRole('checkbox', { name: 'Me' })).toBeChecked();
    expect(await screen.findByRole('checkbox', { name: 'Sam Lee' })).not.toBeChecked();
    // Me is the only ticked entry: it cannot be unticked
    expect(screen.getByRole('checkbox', { name: 'Me' })).toBeDisabled();
  });

  it('rows in three parts: time, marker and title, meta', async () => {
    vi.useFakeTimers({
      shouldAdvanceTime: true,
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
    vi.setSystemTime(new Date(2026, 11, 25, 15, 30, 0));
    const garden = [{ id: uuid(1001), title: 'Garden', kind: 'project' as const }];
    const viewing = agendaEvent(1, '2026-12-25T15:00', '2026-12-25T16:00', {
      links: garden,
      recurring: true,
    });
    agendaServer(() => ({
      ...empty,
      now: [viewing],
      overdue: [
        agendaTask(1, { dueDate: '2026-12-18', title: 'Late task', links: garden }),
        { ...deadline(2, '2026-12-20'), title: 'Tax return' },
      ],
      overdueTotal: 2,
      today: [
        agendaTask(3, {
          title: 'Bike shop',
          done: true,
          status: 'done',
          completedAt: at('2026-12-25T11:15'),
          completedBy: uuid(77),
        }),
        viewing,
        agendaTask(4, { title: 'Packing list', home: 'resources' }),
      ],
      tomorrow: [agendaTask(5, { dueDate: '2026-12-26', title: 'Book viewing' })],
    }));
    renderAgenda();
    const overdue = await section('Overdue');
    const [late, tax] = within(overdue).getAllByRole('listitem');
    expect(late).toHaveTextContent('18 Dec');
    expect(late).toHaveTextContent('Garden');
    expect(tax).toHaveTextContent('20 Dec');
    expect(within(tax!).getByRole('img', { name: 'Project deadline' })).toBeInTheDocument();
    expect(tax).toHaveTextContent('Project deadline');
    const today = await section('Today');
    expect(within(today).getByRole('heading')).toHaveTextContent('Today · Fri 25 Dec');
    expect(await within(today).findByText('Done by Sam Lee · Inbox')).toBeInTheDocument();
    const items = within(today).getAllByRole('listitem');
    expect(items[0]?.querySelector('[data-part="time"]')).toHaveTextContent('11:15');
    expect(items[0]?.querySelector('[data-part="meta"]')).toHaveTextContent(
      'Done by Sam Lee · Inbox',
    );
    expect(items.map((li) => li.textContent?.replace(/\s+/g, ' '))).toEqual([
      expect.stringContaining('Bike shop'),
      expect.stringContaining('15:00–16:00'),
      'NOW 15:30',
      expect.stringContaining('Today'),
    ]);
    expect(items[1]).toHaveTextContent('Now · Garden');
    expect(within(items[1]!).getByRole('img', { name: 'Repeats' })).toBeInTheDocument();
    expect(items[3]).toHaveTextContent('Resources');
    const tomorrow = await section('Tomorrow');
    expect(within(tomorrow).getByRole('heading')).toHaveTextContent('Tomorrow · Sat 26 Dec');
    expect(
      within(tomorrow).getByRole('listitem').querySelector('[data-part="time"]'),
    ).toHaveTextContent(/^$/);
    expect(screen.getByText('Friday 25 December')).toBeInTheDocument();
  });

  it('date helpers and the NOW line position', () => {
    expect(longDate('2026-12-22')).toBe('Tuesday\u00a022\u00a0December');
    expect(headingDate('2026-12-22')).toBe('Tue\u00a022\u00a0Dec');
    expect(shortDate('2026-12-18')).toBe('18\u00a0Dec');
    const t = Date.parse(at('2026-12-25T12:00'));
    const early = agendaEvent(1, '2026-12-25T09:00', '2026-12-25T10:00');
    const later = agendaEvent(2, '2026-12-25T13:00', '2026-12-25T14:00');
    const open = agendaTask(3);
    const line = withNowLine([early, later, open], t);
    expect(line[1]).not.toHaveProperty('kind');
    expect(withNowLine([early, open], t)[2]).toBe(open);
    expect(withNowLine([], t)).toEqual([]);
  });

  it('below 1280 px the filters open in an overlay from the Filters button; Esc closes it', async () => {
    localStorage.setItem(agendaPrefsKey(S), JSON.stringify({ assignees: ['me'] }));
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
    expect(await within(sheet).findByRole('checkbox', { name: 'Me' })).toBeChecked();
    await waitFor(() => expect(panelLoads).toContain('members'));
    server.events.removeAllListeners('request:start');
    await userEvent.click(within(sheet).getByRole('button', { name: 'Reset' }));
    await waitFor(() => expect(queries.at(-1)!.get('assignees')).toBeNull());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull());
    expect(button).toHaveFocus();
  });

  it('the NOW card shows the current event, the time left, the place and its location', async () => {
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
    expect(within(now).getByRole('heading')).toHaveTextContent('Now · 09:30');
    expect(now).toHaveTextContent('09:00–10:00 · ends in 30 min · Room 4');
    expect(now).toHaveTextContent('Inbox');
    // one link per card: the title opens the event
    expect(within(now).getAllByRole('link')).toHaveLength(1);
    // the NOW line in Today
    expect(within(await section('Today')).getByText('NOW 09:30')).toBeInTheDocument();
    await userEvent.click(within(now).getByRole('link', { name: 'Event 1' }));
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
    expect(screen.getByText('Saturday 26 December')).toBeInTheDocument();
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

  it('viewer: no checkbox', async () => {
    const viewerSpace = sampleSpaces[2]!.id;
    agendaServer(() => ({ ...empty, today: [agendaTask(1)] }), viewerSpace);
    renderAgenda(viewerSpace);
    await section('Today');
    expect(screen.queryByRole('checkbox', { name: 'Done: Task 1' })).toBeNull();
    expect(screen.queryByLabelText('Add task for today')).toBeNull();
    expect(screen.queryByRole('button', { name: 'New event' })).toBeNull();
  });
  describe('completion rows: undo', () => {
    const routine = (version: number) =>
      fullTask(taskEntry(1, { id: uuid(3001), title: 'Routine 1' }), {
        version,
        repeatRule: 'FREQ=DAILY',
        repeatMode: 'by_schedule',
        dueDate: '2026-12-26',
      });
    const latestEntry = (taskVersion: number, voidedAt: string | null = null) => ({
      id: uuid(6001),
      spaceId: S,
      taskId: uuid(3001),
      kind: 'completion',
      userId: sampleMe.id,
      occurredAt: at('2026-12-25T08:30'),
      source: null,
      startedAt: null,
      endedAt: null,
      durationSeconds: null,
      eventId: null,
      completionId: null,
      fromStatus: null,
      toStatus: null,
      dueDate: '2026-12-25',
      nextDueDate: null,
      taskVersion,
      voidedAt,
      voidedBy: voidedAt ? sampleMe.id : null,
      note: '',
      createdAt: at('2026-12-25T08:30'),
      updatedAt: at('2026-12-25T08:30'),
    });
    const latest = (taskVersion: number) => ({
      entries: [latestEntry(taskVersion)],
      nextCursor: null,
      stats: {
        completions: 1,
        lastCompletedAt: at('2026-12-25T08:30'),
        totalSeconds: 0,
        unlinkedSeconds: 0,
      },
    });
    function undoServer(taskVersion: number, undoStatus = 200) {
      let undone = false;
      const undos: unknown[] = [];
      agendaServer(() => ({
        ...empty,
        today: undone
          ? [agendaTask(1, { isRoutine: true, version: 4 })]
          : [completion(1, '2026-12-25T08:30')],
      }));
      server.use(
        http.get(`${API}/api/tasks/${uuid(3001)}`, () => HttpResponse.json(routine(3))),
        http.get(`${API}/api/tasks/${uuid(3001)}/log`, ({ request }) => {
          expect(new URL(request.url).searchParams.get('limit')).toBe('1');
          return HttpResponse.json(latest(taskVersion));
        }),
        http.post(`${API}/api/task-log/${uuid(6001)}/undo`, async ({ request }) => {
          undos.push(await request.json());
          if (undoStatus === 409)
            return HttpResponse.json(
              { error: 'conflict', current: routine(4), conflictingFields: ['version'] },
              { status: 409 },
            );
          undone = true;
          return HttpResponse.json({
            task: { ...routine(4), dueDate: '2026-12-25' },
            entry: latestEntry(taskVersion, at('2026-12-25T08:35')),
          });
        }),
      );
      return { undos };
    }
    const mark = () => screen.findByRole('button', { name: 'Undo completion of Routine 1' });

    it('the check mark undoes the completion with the task version', async () => {
      const { undos } = undoServer(3);
      renderAgenda();
      await userEvent.click(await mark());
      await waitFor(() => expect(undos).toEqual([{ baseVersion: 3 }]));
      expect(await screen.findByText('Completion undone')).toBeInTheDocument();
      // Agenda refetched: the routine is back as an open task
      expect(await screen.findByRole('checkbox', { name: 'Done: Task 1' })).toBeInTheDocument();
    });

    it('a task cached before the completion is read again on click', async () => {
      const { undos } = undoServer(3);
      const { qc } = renderAgenda();
      // e.g. read by the quick check before completing (kept 30 s): an older version
      qc.setQueryData(['task', uuid(3001)], routine(2));
      await userEvent.click(await mark());
      await waitFor(() => expect(undos).toEqual([{ baseVersion: 3 }]));
      expect(await screen.findByText('Completion undone')).toBeInTheDocument();
    });

    it('the task changed since: disabled with the reason, nothing sent', async () => {
      const { undos } = undoServer(2);
      renderAgenda();
      const button = await mark();
      await userEvent.hover(button);
      await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
      expect(button).toHaveAccessibleDescription(
        'Can’t undo: the task changed after this completion. Use History.',
      );
      await userEvent.click(button);
      expect(undos).toEqual([]);
    });

    it('a 409 from the undo shows the reason as a toast', async () => {
      undoServer(3, 409);
      renderAgenda();
      await userEvent.click(await mark());
      const toasts = await screen.findAllByText(
        'Can’t undo: the task changed after this completion. Use History.',
      );
      expect(toasts.length).toBeGreaterThan(0);
    });

    it('viewer: a plain check mark, no button', async () => {
      const viewerSpace = sampleSpaces[2]!.id;
      agendaServer(() => ({ ...empty, today: [completion(1, '2026-12-25T08:30')] }), viewerSpace);
      renderAgenda(viewerSpace);
      await section('Today');
      expect(await screen.findByRole('img', { name: 'Completed' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /Undo completion/ })).toBeNull();
    });
  });
});

describe('Agenda "In Inbox" markers (P13Markers)', () => {
  it('a configured, unsent task or event carries the marker; it opens the Inbox panel', async () => {
    agendaServer(() => ({
      ...empty,
      today: [
        agendaTask(1, { title: 'Unsent task', home: 'inbox' }),
        agendaTask(2, { title: 'Filed task', home: 'tasks' }),
        agendaEvent(3, '2026-12-25T10:00', '2026-12-25T11:00', {
          title: 'Unsent event',
          home: 'inbox',
        }),
        agendaEvent(4, '2026-12-25T12:00', '2026-12-25T13:00', {
          title: 'Filed event',
          home: 'calendar',
        }),
      ],
    }));
    renderAgenda();
    const today = await section('Today');
    await within(today).findByText('Unsent task');
    const markers = within(today).getAllByRole('link', { name: /^In Inbox: open / });
    expect(markers.map((m) => m.getAttribute('aria-label'))).toEqual([
      'In Inbox: open Unsent task in the Inbox',
      'In Inbox: open Unsent event in the Inbox',
    ]);
    expect(markers[0]).toHaveAttribute('href', `/s/${S}/inbox/items/${uuid(3001)}`);
    expect(markers[1]).toHaveAttribute('href', `/s/${S}/inbox/items/${uuid(5003)}`);
  });
});

describe('locationOf: the home chip of an Agenda row (2026-12-29)', () => {
  it('no "Tasks" for a task in Tasks; "Inbox" for an unsent one; a link wins', () => {
    expect(locationOf(agendaTask(1, { home: 'tasks' }))).toBeNull();
    expect(locationOf(agendaTask(1, { home: 'inbox' }))).toBe('Inbox');
    expect(
      locationOf(
        agendaTask(1, { home: 'tasks', links: [{ id: uuid(1), title: 'Move', kind: 'project' }] }),
      ),
    ).toBe('Move');
    expect(
      locationOf(agendaEvent(2, '2026-12-25T09:00', '2026-12-25T10:00', { home: 'calendar' })),
    ).toBeNull();
  });
});

describe('Agenda: overdue reschedule (2026-12-30)', () => {
  it("the Overdue row's date is a button: Next week saves the date at once, with Undo", async () => {
    const today = todayLocal();
    const due = addDays(today, -1);
    const { writes } = agendaServer(() => ({
      ...empty,
      overdue: [agendaTask(1, { dueDate: due, title: 'Late task', version: 4 })],
      overdueTotal: 1,
    }));
    renderAgenda();
    const overdue = await section('Overdue');
    const button = await within(overdue).findByRole('button', {
      name: /^Overdue since \S+ \d+ \S+( \d{4})?, reschedule$/,
    });
    await userEvent.click(button);
    const pop = await screen.findByRole('dialog', { name: 'Reschedule' });
    const next = quickDueDates(today, 'monday')[2]!.date;
    await userEvent.click(within(pop).getByRole('button', { name: /^Next week/ }));
    await waitFor(() => expect(writes.at(-1)?.body).toEqual({ baseVersion: 4, dueDate: next }));
    expect(screen.queryByRole('dialog', { name: 'Reschedule' })).toBeNull();
    expect(await screen.findByText(/^Moved to /)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(writes.at(-1)?.body).toEqual({ baseVersion: 5, dueDate: due }));
  });
});

describe('Agenda: Stage 4 improvements', () => {
  it('#14: highlights in-progress tasks on Agenda', async () => {
    const today = todayLocal();
    agendaServer(() => ({
      ...empty,
      today: [
        agendaTask(1, { dueDate: today, title: 'Active task', status: 'in_progress' }),
        agendaTask(2, { dueDate: today, title: 'Plain task', status: 'todo' }),
      ],
    }));
    renderAgenda();
    const todaySec = await section('Today');
    const activeLink = await within(todaySec).findByRole('link', { name: 'Active task' });
    const activeRow = activeLink.closest('li')!;
    expect(activeRow).toHaveAttribute('data-in-progress', 'true');
    expect(within(activeRow).getByText('In progress')).toBeInTheDocument();
    const plainRow = within(todaySec).getByRole('link', { name: 'Plain task' }).closest('li')!;
    expect(plainRow).not.toHaveAttribute('data-in-progress');
  });

  it('#23: replaces top Open Calendar button with + Add button defaulting dates to today', async () => {
    const today = todayLocal();
    agendaServer(() => empty);
    renderAgenda();
    const addBtn = await screen.findByRole('button', { name: 'Add' });
    // Top header has Add instead of Open Calendar (only the bottom link remains)
    await screen.findByRole('link', { name: 'Open Calendar' });
    expect(screen.getAllByRole('link', { name: 'Open Calendar' })).toHaveLength(1);
    await userEvent.click(addBtn);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Task' }));
    const dialog = await screen.findByRole('dialog', { name: 'Task details' });
    const dueInput = within(dialog).getByLabelText('Due date') as HTMLInputElement;
    const [y, m, d] = today.split('-');
    expect(dueInput.value).toContain(y!);
    expect(dueInput.value).toContain(String(Number(m!)));
    expect(dueInput.value).toContain(String(Number(d!)));
  });

  it('#37: pins in_progress tasks right against the NOW line and unpins when status changes', () => {
    const today = '2030-06-15';
    const pastEvent = agendaEvent(1, `${today}T09:00`, `${today}T09:30`, {
      title: 'Morning standup',
    });
    const laterEvent = agendaEvent(2, `${today}T15:00`, `${today}T16:00`, {
      title: 'Afternoon sync',
    });
    const nowMs = Math.floor(
      (Date.parse(pastEvent.startsAt) + Date.parse(laterEvent.startsAt)) / 2,
    );
    const todoTask = agendaTask(3, { dueDate: today, title: 'Todo task', status: 'todo' });
    const activeTask = agendaTask(4, {
      dueDate: today,
      title: 'Working on it',
      status: 'in_progress',
    });

    const pinned = withNowLine([pastEvent, laterEvent, todoTask, activeTask], nowMs);
    const nowIdx = pinned.findIndex((i) => typeof i === 'symbol');
    expect(nowIdx).toBe(1);
    expect(pinned[nowIdx + 1]).toBe(activeTask);
    expect(pinned[nowIdx + 2]).toBe(laterEvent);
    expect(pinned[nowIdx + 3]).toBe(todoTask);

    // When status changes away from in_progress, it moves back to its normal position
    const unpinnedTask = { ...activeTask, status: 'todo' as const };
    const after = withNowLine([pastEvent, laterEvent, todoTask, unpinnedTask], nowMs);
    const afterNowIdx = after.findIndex((i) => typeof i === 'symbol');
    expect(afterNowIdx).toBe(1);
    expect(after[afterNowIdx + 1]).toBe(laterEvent);
    expect(after[afterNowIdx + 2]).toBe(todoTask);
    expect(after[afterNowIdx + 3]).toBe(unpinnedTask);
  });
});
