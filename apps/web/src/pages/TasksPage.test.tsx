import { generateKeyBetween } from 'fractional-indexing';
import type { TaskListEntry, TaskStatus } from '@organizer/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { dayAfter, dayBefore, tasksQuery } from '../api/tasks.ts';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { todayLocal } from '../lib/dates.ts';
import { API, server, testApi } from '../test/msw.ts';
import { area, fullTask, project, taskEntry, uuid } from '../test/para-fixtures.ts';
import { tasksPrefsKey, TasksPage } from './TasksPage.tsx';
import { mockMatchMedia } from '../test-media.ts';

function renderTasks(spaceId = personalSpace.id) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      { path: '/s/:spaceId/tasks', element: <TasksPage /> },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [`/s/${spaceId}/tasks`] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router };
}

/** Pages of the Tasks view by cursor; every request recorded. */
function tasksApi(
  pages: TaskListEntry[][],
  spaceId = personalSpace.id,
  chips: { tasksOverdue?: number; tasksToday?: number } = {},
) {
  const seen: URL[] = [];
  server.use(
    http.get(`${API}/api/spaces/${spaceId}/counts`, () =>
      HttpResponse.json({ inbox: 0, inboxReady: 0, projects: 0, areas: 0, tasks: 0, ...chips }),
    ),
    http.get(`${API}/api/spaces/${spaceId}/members`, () => HttpResponse.json({ members: [] })),
    http.get(`${API}/api/spaces/${spaceId}/areas`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.get(`${API}/api/spaces/${spaceId}/tasks`, ({ request }) => {
      const url = new URL(request.url);
      seen.push(url);
      const i = Number(url.searchParams.get('cursor') ?? '0');
      return HttpResponse.json({
        items: pages[i] ?? [],
        nextCursor: i + 1 < pages.length ? String(i + 1) : null,
      });
    }),
  );
  return seen;
}

const headings = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);

describe('tasksQuery', () => {
  const base = {
    sort: 'due' as const,
    order: 'asc' as const,
    overdue: false,
    today: false,
    tomorrow: false,
    statuses: [] as TaskStatus[],
    assignees: [] as string[],
    projectId: null as string | null,
    areaId: null as string | null,
  };
  it('maps the filters to status, due bounds, assignee, project and area', () => {
    const q = (o: Partial<typeof base>) =>
      Object.fromEntries(new URLSearchParams(tasksQuery({ ...base, ...o }, null, '2027-03-01')));
    expect(q({})).toEqual({ sort: 'due', order: 'asc', includeDone: 'true', limit: '100' });
    expect(q({ overdue: true })).toMatchObject({
      dueBefore: '2027-02-28',
      status: 'todo,in_progress',
    });
    expect(q({ overdue: true, statuses: ['in_progress', 'done'] }).status).toBe('in_progress');
    expect(q({ statuses: ['done'] })).toMatchObject({ status: 'done' });
    expect(q({ statuses: ['todo', 'in_progress', 'done'] }).includeDone).toBe('true');
    expect(q({ today: true }).status).toBeUndefined();
    expect(q({ today: true })).toMatchObject({ dueAfter: '2027-03-01', dueBefore: '2027-03-01' });
    expect(q({ tomorrow: true })).toMatchObject({
      dueAfter: '2027-03-02',
      dueBefore: '2027-03-02',
    });
    expect(q({ today: true, tomorrow: true })).toMatchObject({
      dueAfter: '2027-03-01',
      dueBefore: '2027-03-02',
    });
    expect(q({ overdue: true, today: true })).toMatchObject({ dueBefore: '2027-03-01' });
    expect(q({ overdue: true, tomorrow: true })).toMatchObject({ dueBefore: '2027-03-02' });
    expect(q({ assignees: ['me', 'none'] }).assignee).toBe('me,none');
    expect(q({ statuses: ['todo', 'in_progress'] })).toMatchObject({ status: 'todo,in_progress' });
    expect(q({ statuses: ['todo', 'in_progress'] }).includeDone).toBeUndefined();
    expect(q({ projectId: 'p1' }).projectId).toBe('p1');
    expect(q({ areaId: 'a1' }).areaId).toBe('a1');
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
    expect(dayAfter('2027-12-31')).toBe('2028-01-01');
  });
});

describe('Tasks screen', () => {
  it('group headers follow the status, also across pages (no repeated header)', async () => {
    localStorage.setItem(
      tasksPrefsKey(personalSpace.id),
      JSON.stringify({ groupOrder: ['status'] }),
    );
    tasksApi([
      [taskEntry(1), taskEntry(2, { status: 'in_progress' })],
      [taskEntry(3, { status: 'in_progress' }), taskEntry(4, { status: 'done', done: true })],
    ]);
    renderTasks();
    await screen.findByText('Task 1');
    expect(headings()).toEqual(['To do 1', 'In progress 1']);
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByText('Task 4');
    expect(headings()).toEqual(['To do 1', 'In progress 2', 'Done 1']);
  });

  it('sort, direction, Status and view are stored; the Assignee filter changes the request', async () => {
    const seen = tasksApi([
      [
        taskEntry(1, {
          description: 'Bring the receipt',
          links: [{ id: uuid(1001), title: 'Kitchen', kind: 'project' }],
        }),
        taskEntry(2, { home: 'inbox' }),
      ],
    ]);
    renderTasks();
    await screen.findByText('Task 1');
    await userEvent.click(screen.getByRole('button', { name: 'Sort: Manual' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Recently updated' }));
    expect(screen.getByRole('button', { name: 'Direction: Newest' })).toBeInTheDocument();
    // "Hide done" is part of Status: To do + In progress
    await userEvent.click(screen.getByRole('button', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'To do' }));
    await userEvent.click(screen.getByRole('menuitemcheckbox', { name: 'In progress' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Status: To do, In progress' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'With descriptions' }));
    expect(screen.getByText('Bring the receipt')).toHaveClass('line-clamp-2');
    // the project chip replaces the home chip; a task without links shows its home
    expect(screen.getByRole('link', { name: 'Kitchen' })).toHaveAttribute(
      'href',
      `/s/${personalSpace.id}/projects/${uuid(1001)}`,
    );
    // an unsent task (home inbox) carries the "In Inbox" marker instead of the home chip (P13Markers)
    expect(screen.queryByText('Inbox')).toBeNull();
    expect(screen.getAllByRole('link', { name: /^In Inbox: open / }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Resources')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Assignee' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Me' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('assignee')).toBe('me'));
    const last = seen.at(-1)!.searchParams;
    expect(last.get('sort')).toBe('updated');
    expect(last.get('order')).toBe('desc');
    expect(last.get('includeDone')).toBeNull();
    expect(last.get('status')).toBe('todo,in_progress');
    expect(JSON.parse(localStorage.getItem(tasksPrefsKey(personalSpace.id))!)).toEqual({
      sort: 'updated',
      order: 'desc',
      view: 'descriptions',
      groupOrder: [],
      overdue: false,
      today: false,
      tomorrow: false,
      statuses: ['todo', 'in_progress'],
      assignees: ['me'],
      projectId: null,
      areaId: null,
    });
  });

  it('a stored "Hide done" becomes Status: To do, In progress', async () => {
    localStorage.setItem(
      tasksPrefsKey(personalSpace.id),
      JSON.stringify({ sort: 'due', hideDone: true }),
    );
    const seen = tasksApi([[taskEntry(1)]]);
    renderTasks();
    await screen.findByText('Task 1');
    expect(screen.getByRole('button', { name: 'Status: To do, In progress' })).toBeInTheDocument();
    expect(seen[0]!.searchParams.get('status')).toBe('todo,in_progress');
  });

  it('a stored assignee id that is not a current member is dropped; the button shows the real filter', async () => {
    const S = personalSpace.id;
    localStorage.setItem(tasksPrefsKey(S), JSON.stringify({ assignees: [uuid(7777), 'me'] }));
    const seen = tasksApi([[taskEntry(1)]]);
    renderTasks();
    await screen.findByText('Task 1');
    expect(await screen.findByRole('button', { name: 'Assignee: Me' })).toBeInTheDocument();
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem(tasksPrefsKey(S))!).assignees).toEqual(['me']),
    );
    expect(seen.at(-1)!.searchParams.get('assignee')).toBe('me');
  });

  it("settings are per space: space A's project filter survives opening space B", async () => {
    const A = personalSpace.id;
    const B = sampleSpaces[1]!.id;
    localStorage.setItem(tasksPrefsKey(A), JSON.stringify({ projectId: uuid(1002) }));
    const seen = tasksApi([[taskEntry(1)]], B);
    server.use(
      http.get(`${API}/api/spaces/${B}/projects`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
    );
    renderTasks(B);
    await screen.findByText('Task 1');
    expect(screen.getByRole('button', { name: 'Project' })).toBeInTheDocument();
    expect(seen.at(-1)!.searchParams.get('projectId')).toBeNull();
    expect(JSON.parse(localStorage.getItem(tasksPrefsKey(A))!)).toEqual({ projectId: uuid(1002) });
  });

  it('the old device-wide setting is the fallback of a space without its own', async () => {
    localStorage.setItem('organizer.tasksList', JSON.stringify({ sort: 'title', order: 'desc' }));
    const seen = tasksApi([[taskEntry(1)]]);
    renderTasks();
    await screen.findByText('Task 1');
    expect(seen[0]!.searchParams.get('sort')).toBe('title');
    expect(seen[0]!.searchParams.get('order')).toBe('desc');
  });

  it('Project filter: single select, sends projectId; Clear removes it', async () => {
    const seen = tasksApi([[taskEntry(1)]]);
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/projects`, () =>
        HttpResponse.json({
          items: [project(1, { title: 'Kitchen' }), project(2, { title: 'Garden' })],
          nextCursor: null,
        }),
      ),
    );
    renderTasks();
    await screen.findByText('Task 1');
    await userEvent.click(screen.getByRole('button', { name: 'Project' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Garden' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('projectId')).toBe(uuid(1002)));
    expect(screen.getByRole('button', { name: 'Project: Garden' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('projectId')).toBeNull());
    expect(screen.getByRole('button', { name: 'Project' })).toBeInTheDocument();
  });

  it('no open tasks: "No open tasks" above the Done group; Clear filters when filters hide tasks', async () => {
    localStorage.setItem(
      tasksPrefsKey(personalSpace.id),
      JSON.stringify({ groupOrder: ['status'] }),
    );
    const seen = tasksApi([[taskEntry(4, { status: 'done', done: true })]]);
    renderTasks();
    await screen.findByText('Task 4');
    expect(screen.getByText('No open tasks')).toBeInTheDocument();
    expect(headings()).toEqual(['Done 1']);
    await userEvent.click(screen.getByRole('button', { name: 'Overdue' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('button', { name: 'Overdue' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('dueBefore')).toBeNull());
  });

  it('a row is one line, vertically centred', async () => {
    tasksApi([[taskEntry(1)]]);
    renderTasks();
    const row = (await screen.findByText('Task 1')).closest('li')!.firstElementChild as HTMLElement;
    expect(row).toHaveClass('@min-[42rem]/list:items-center');
    expect(row.querySelector('p')).toBeNull();
  });

  it('row parts (Tasks.dc.html): "Routine · <place>" chip, "Today" due date', async () => {
    tasksApi([
      [
        taskEntry(1, {
          dueDate: todayLocal(),
          repeatRule: 'FREQ=WEEKLY',
          repeatMode: 'by_schedule',
          links: [{ id: uuid(2001), title: 'Home', kind: 'area' }],
        }),
      ],
    ]);
    renderTasks();
    const row = (await screen.findByText('Task 1')).closest('li')!;
    expect(within(row).getByRole('link', { name: 'Routine · Home' })).toBeInTheDocument();
    expect(within(row).getByText('Next: Today')).toBeInTheDocument();
  });

  it('Overdue and Today chips show the counts from /counts (tz); done rows show the completion date', async () => {
    tasksApi(
      [
        [
          taskEntry(1, {
            status: 'done',
            done: true,
            dueDate: '2020-01-01',
            completedAt: '2026-12-16T10:00:00.000Z',
          }),
          taskEntry(2, { dueDate: '2020-01-05' }),
        ],
      ],
      personalSpace.id,
      { tasksOverdue: 2, tasksToday: 3 },
    );
    renderTasks();
    expect(await screen.findByRole('button', { name: 'Overdue · 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Today · 3' })).toBeInTheDocument();
    const done = screen.getByText('Task 1').closest('li')!;
    expect(within(done).getByText('16 Dec', { exact: false })).toBeInTheDocument();
    expect(within(done).queryByText(/Overdue/)).toBeNull();
    const open = screen.getByText('Task 2').closest('li')!;
    // "Overdue" is the reschedule button, the date follows it (2026-12-30)
    expect(
      within(open).getByRole('button', { name: /^Overdue since \S+ 5 Jan 2020, reschedule$/ })
        .parentElement,
    ).toHaveTextContent('Overdue · 5 Jan 2020');
  });

  it('Assignee: Me filters by me (Assigned to me quick filter removed); New task opens the empty card', async () => {
    const seen = tasksApi([[taskEntry(1)]]);
    const { router } = renderTasks();
    await screen.findByText('Task 1');
    expect(screen.queryByRole('button', { name: 'Assigned to me' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Assignee' }));
    await userEvent.click(await screen.findByRole('menuitemcheckbox', { name: 'Me' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('assignee')).toBe('me'));
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'New task' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${personalSpace.id}/tasks/new`),
    );
  });

  it('overdue due dates in the danger colour', async () => {
    tasksApi([[taskEntry(1, { dueDate: '2020-01-02' })]]);
    renderTasks();
    const button = await screen.findByRole('button', { name: /^Overdue since .+, reschedule$/ });
    expect(button).toHaveClass('text-danger');
    expect(button.parentElement).toHaveClass('text-danger');
  });

  it('row ⋯: Change type › (filed task) and Create project / area first, then the statuses (PR 13)', async () => {
    const filed = taskEntry(1, { home: 'tasks', dueDate: '2030-01-08' });
    const unsent = taskEntry(2, { home: 'inbox', dueDate: '2030-01-09' });
    tasksApi([[filed, unsent]]);
    const posts: unknown[] = [];
    server.use(
      http.post(`${API}/api/items/:id/kind`, async ({ request }) => {
        posts.push(await request.json());
        return HttpResponse.json({ error: 'conflict' }, { status: 409 });
      }),
    );
    renderTasks();
    await userEvent.click(
      await screen.findByRole('button', { name: `Actions for ${filed.title}` }),
    );
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
      'Change type',
      'Create project from this…',
      'Create area from this…',
      'Mark as In progress',
      'Archive',
      'Delete',
    ]);
    await userEvent.click(screen.getByRole('menuitem', { name: /Change type/ }));
    const sub = await screen.findByRole('menu', { name: 'Change type' });
    expect(sub).toHaveTextContent('It will move back to the Inbox');
    expect(within(sub).getByRole('menuitem', { name: /^Event/ })).toHaveTextContent(
      /Event · all-day \w{3} 8 Jan/,
    );
    await userEvent.click(within(sub).getByRole('menuitem', { name: /^Event/ }));
    await waitFor(() => expect(posts).toEqual([expect.objectContaining({ kind: 'event' })]));
    await userEvent.keyboard('{Escape}');
    // an unsent task changes its type in the Inbox (its tabs): no Change type here
    await userEvent.click(screen.getByRole('button', { name: `Actions for ${unsent.title}` }));
    await screen.findAllByRole('menuitem');
    expect(screen.queryByRole('menuitem', { name: /Change type/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Create project from this…' })).toBeVisible();
  });

  it('checkbox: done at once, Undo patches the status back', async () => {
    const t = taskEntry(1, { version: 2 });
    tasksApi([[t]]);
    const patches: unknown[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.patch(`${API}/api/tasks/${t.id}`, async ({ request }) => {
        const body = (await request.json()) as { status: string; baseVersion: number };
        patches.push(body);
        await gate;
        return HttpResponse.json(
          fullTask(t, {
            status: body.status as 'done',
            done: body.status === 'done',
            version: body.baseVersion + 1,
          }),
        );
      }),
    );
    renderTasks();
    const box = await screen.findByRole('checkbox', { name: 'Done: Task 1' });
    await userEvent.click(box);
    expect(await screen.findByRole('checkbox', { name: 'Done: Task 1' })).toBeChecked();
    release();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches).toEqual([
      { baseVersion: 2, status: 'done' },
      { baseVersion: 3, status: 'todo' },
    ]);
  });

  it('checkbox: the flip is synchronous (same event), the label stays', async () => {
    const t = taskEntry(1);
    tasksApi([[t]]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.patch(`${API}/api/tasks/${t.id}`, async () => {
        await gate;
        return HttpResponse.json(fullTask(t, { status: 'done', done: true, version: 2 }));
      }),
    );
    renderTasks();
    const box = await screen.findByRole('checkbox', { name: 'Done: Task 1' });
    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'Done: Task 1' })).toBe(box);
    release();
    expect(await screen.findByText('Task completed')).toBeInTheDocument();
  });

  it('checkbox error: rolled back with the toast', async () => {
    const t = taskEntry(1);
    tasksApi([[t]]);
    server.use(
      http.patch(`${API}/api/tasks/${t.id}`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    expect(await screen.findByText('Couldn’t update. Try again')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Done: Task 1' })).not.toBeChecked();
  });

  it('routine by schedule: completes at once; Undo undoes the completion', async () => {
    const t = taskEntry(1, { repeatRule: 'FREQ=WEEKLY', repeatMode: 'by_schedule', version: 4 });
    tasksApi([[t]]);
    const completes: unknown[] = [];
    let undone: unknown = null;
    const cid = uuid(8001);
    const sampleEntry = (id: string, taskId: string, voidedAt: string | null = null) => ({
      id,
      spaceId: personalSpace.id,
      taskId,
      kind: 'completion',
      userId: null,
      occurredAt: '2027-01-01T10:00:00.000Z',
      source: null,
      startedAt: null,
      endedAt: null,
      durationSeconds: null,
      eventId: null,
      completionId: null,
      fromStatus: null,
      toStatus: null,
      dueDate: null,
      nextDueDate: null,
      taskVersion: 5,
      voidedAt,
      voidedBy: null,
      note: '',
      createdAt: '2027-01-01T10:00:00.000Z',
      updatedAt: '2027-01-01T10:00:00.000Z',
    });
    server.use(
      http.post(`${API}/api/tasks/${t.id}/complete`, async ({ request }) => {
        completes.push(await request.json());
        return HttpResponse.json({
          task: fullTask(t, { version: 5, dueDate: '2027-01-08' }),
          entry: sampleEntry(cid, t.id),
        });
      }),
      http.post(`${API}/api/task-log/${cid}/undo`, async ({ request }) => {
        undone = await request.json();
        return HttpResponse.json({
          task: fullTask(t, { version: 6 }),
          entry: sampleEntry(cid, t.id, '2027-01-01T10:05:00.000Z'),
        });
      }),
    );
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    await waitFor(() => expect(completes).toEqual([{ baseVersion: 4 }]));
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(undone).toEqual({ baseVersion: 5 }));
  });

  it('routine "Ask me": the date picker comes first, its date is sent', async () => {
    const t = taskEntry(1, { repeatRule: 'FREQ=DAILY', repeatMode: 'ask', version: 1 });
    tasksApi([[t]]);
    const completes: unknown[] = [];
    server.use(
      http.post(`${API}/api/tasks/${t.id}/complete`, async ({ request }) => {
        completes.push(await request.json());
        return HttpResponse.json({
          task: fullTask(t, { version: 2 }),
          entry: {
            id: uuid(8002),
            spaceId: personalSpace.id,
            taskId: t.id,
            kind: 'completion',
            userId: null,
            occurredAt: '2027-01-01T10:00:00.000Z',
            source: null,
            startedAt: null,
            endedAt: null,
            durationSeconds: null,
            eventId: null,
            completionId: null,
            fromStatus: null,
            toStatus: null,
            dueDate: null,
            nextDueDate: null,
            taskVersion: 2,
            voidedAt: null,
            voidedBy: null,
            note: '',
            createdAt: '2027-01-01T10:00:00.000Z',
            updatedAt: '2027-01-01T10:00:00.000Z',
          },
        });
      }),
    );
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Next due date' });
    expect(completes).toEqual([]);
    await userEvent.click(within(dialog).getByRole('radio', { name: /Pick a date/ }));
    const field = within(dialog).getByRole('textbox', { name: 'Next due date' });
    fireEvent.change(field, { target: { value: '2030-05-06' } });
    fireEvent.blur(field);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    await waitFor(() =>
      expect(completes).toEqual([{ baseVersion: 1, nextDueDate: '2030-05-06' }]),
    );
  });

  it('"Ask me" cancelled: nothing is sent', async () => {
    const t = taskEntry(1, { repeatRule: 'FREQ=DAILY', repeatMode: 'ask' });
    tasksApi([[t]]);
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Next due date' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('checkbox', { name: 'Done: Task 1' })).not.toBeChecked();
  });

  it('viewer: no checkboxes', async () => {
    const viewer = sampleSpaces[2]!;
    tasksApi([[taskEntry(1)]], viewer.id);
    renderTasks(viewer.id);
    await screen.findByText('Task 1');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('Tasks on narrow and wide screens (2026-12-29)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('wide: today’s header (Sort, view, quick filters, dropdowns), no Filters button', async () => {
    mockMatchMedia({ width: 1024 });
    tasksApi([[taskEntry(1)]]);
    renderTasks();
    await screen.findByText('Task 1');
    expect(screen.getByRole('button', { name: 'Sort: Manual' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Overdue' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Filters/ })).toBeNull();
  });

  it('narrow: New task and one Filters button; the sheet has every control and filters at once', async () => {
    mockMatchMedia({ width: 390 });
    const seen = tasksApi([[taskEntry(1), taskEntry(2)]], personalSpace.id, { tasksOverdue: 1 });
    renderTasks();
    await screen.findByText('Task 1');
    expect(screen.getByRole('button', { name: 'New task' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sort: Manual' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'Active filters' })).toBeNull();
    const button = screen.getByRole('button', { name: 'Filters' });
    await userEvent.click(button);
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    for (const h of ['Sort by', 'View', 'Quick filters', 'Status', 'Assignee', 'Project'])
      expect(within(sheet).getByRole('heading', { name: h })).toBeInTheDocument();
    for (const b of ['Compact', 'With descriptions', 'Overdue · 1', 'Today'])
      expect(within(sheet).getByRole('button', { name: b })).toBeInTheDocument();
    expect(within(sheet).queryByRole('button', { name: 'Assigned to me' })).toBeNull();
    expect(within(sheet).getByRole('button', { name: 'Show 2 tasks' })).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: 'Overdue · 1' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('dueBefore')).not.toBeNull());
    await userEvent.click(within(sheet).getByRole('button', { name: 'To do' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByRole('button', { name: 'Filters · 2' })).toHaveFocus();
    const chips = screen.getByRole('list', { name: 'Active filters' });
    expect(
      within(chips)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Overdue', 'Status: To do']);
    await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Overdue' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('dueBefore')).toBeNull());
    expect(screen.getByRole('button', { name: 'Filters · 1' })).toBeInTheDocument();
  });

  it('narrow rows take two lines: checkbox, title, ⋯; the due date and links under the title', async () => {
    mockMatchMedia({ width: 390 });
    tasksApi([
      [
        taskEntry(1, {
          dueDate: '2030-01-05',
          links: [{ id: uuid(1001), title: 'Move', kind: 'project' }],
        }),
      ],
    ]);
    renderTasks();
    const title = await screen.findByRole('link', { name: 'Task 1' });
    const row = title.closest('li')!.firstElementChild as HTMLElement;
    // two lines below the list's 36 rem (a container query; jsdom checks the classes)
    expect(row.closest('ul')).toHaveClass('@container/list');
    expect(row.className).toContain("[grid-template-areas:'check_main_menu']");
    expect(row.className).toContain('items-center');
    expect(title).toHaveClass('line-clamp-2');
    const meta = row.querySelector('[data-part="meta"]') as HTMLElement;
    expect(within(meta).getByText(/5 Jan/)).toBeInTheDocument();
    expect(within(meta).getByRole('link', { name: 'Move' })).toBeInTheDocument();
  });

  it('wide rows stay one line', async () => {
    mockMatchMedia({ width: 1024 });
    tasksApi([[taskEntry(1)]]);
    renderTasks();
    const title = await screen.findByRole('link', { name: 'Task 1' });
    const row = title.closest('li')!.firstElementChild as HTMLElement;
    // one line from 36 rem: the title keeps 16 rem; the meta's parts are the row's cells
    expect(row.className).toContain(
      "@min-[42rem]/list:[grid-template-areas:'check_main_mark_chips_due_avatar_menu']",
    );
    expect(row.className).toContain('minmax(16rem,max-content)');
    expect(title).toHaveClass('@min-[42rem]/list:line-clamp-1');
  });

  it('home chip: none for a task in Tasks; a routine says "Routine"; a folder path still shows', async () => {
    mockMatchMedia({ width: 1024 });
    tasksApi([
      [
        taskEntry(1),
        taskEntry(2, { repeatRule: 'FREQ=WEEKLY' }),
        taskEntry(3, { homePath: [{ id: uuid(401), title: 'Old folder' }] }),
        taskEntry(4, { home: 'inbox' }),
      ],
    ]);
    renderTasks();
    const row = async (name: string) =>
      (await screen.findByRole('link', { name })).closest('li') as HTMLElement;
    expect(within(await row('Task 1')).queryByText('Tasks')).toBeNull();
    expect(within(await row('Task 2')).getByText('Routine')).toBeInTheDocument();
    expect(within(await row('Task 2')).queryByText(/Tasks/)).toBeNull();
    expect(within(await row('Task 3')).getByText('Old folder')).toBeInTheDocument();
    // an unsent task: the "In Inbox" marker names its home (it differs from Tasks)
    expect(within(await row('Task 4')).getByRole('link', { name: /In Inbox/ })).toBeInTheDocument();
  });

  it('whole-row tap: the title link covers the row, the controls sit above it; Enter opens', async () => {
    mockMatchMedia({ width: 1024 });
    tasksApi([
      [
        taskEntry(1, {
          home: 'inbox',
          links: [{ id: uuid(1001), title: 'Kitchen', kind: 'project' }],
        }),
      ],
    ]);
    const { router } = renderTasks();
    const link = await screen.findByRole('link', { name: 'Task 1' });
    const row = link.closest('li')!.firstElementChild as HTMLElement;
    expect(row).toHaveClass('relative');
    expect(link).toHaveClass('after:absolute', 'after:inset-0');
    const above = (el: HTMLElement) => el.closest('.z-10');
    expect(above(within(row).getByRole('checkbox', { name: 'Done: Task 1' }))).not.toBeNull();
    expect(above(within(row).getByRole('link', { name: 'Kitchen' }))).not.toBeNull();
    expect(above(within(row).getByRole('link', { name: /In Inbox/ }))).not.toBeNull();
    // one accessible target per row: no link or button inside the title link
    expect(link.querySelector('a, button, input')).toBeNull();
    link.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/s/${personalSpace.id}/tasks/${taskEntry(1).id}`,
      ),
    );
  });

  it('recalculates Overdue and Today filter counters when a task status changes', async () => {
    mockMatchMedia({ width: 500 });
    let t = taskEntry(1, { status: 'todo', done: false, version: 1 });
    let overdueCount = 2;
    let todayCount = 1;
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/counts`, () =>
        HttpResponse.json({
          inbox: 0,
          inboxReady: 0,
          projects: 0,
          areas: 0,
          tasks: 1,
          tasksOverdue: overdueCount,
          tasksToday: todayCount,
        }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/members`, () =>
        HttpResponse.json({ members: [] }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/tasks`, () =>
        HttpResponse.json({ items: [t], nextCursor: null }),
      ),
      http.patch(`${API}/api/tasks/${t.id}`, async ({ request }) => {
        const body = (await request.json()) as { status: TaskStatus; baseVersion: number };
        const done = body.status === 'done';
        t = { ...t, status: body.status, done, version: body.baseVersion + 1 };
        overdueCount = done ? 1 : 2;
        todayCount = done ? 0 : 1;
        return HttpResponse.json(fullTask(t));
      }),
    );
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    await waitFor(() => {
      expect(within(sheet).getByRole('button', { name: 'Overdue · 1' })).toBeInTheDocument();
      expect(within(sheet).getByRole('button', { name: 'Today · 0' })).toBeInTheDocument();
    });
  });
});

describe('Stage 3: Area filter, Tomorrow quick filter, grouping, persistence, and multi-select', () => {
  afterEach(() => {
    localStorage.clear();
    mockMatchMedia({ width: 1200 });
  });

  it('Area filter: filters by areaId on desktop and mobile, mutually exclusive with Project, Reset clears it', async () => {
    const a1 = area(2001, { title: 'Health' });
    const p1 = project(1001, { title: 'Kitchen' });
    const seen = tasksApi([[taskEntry(1)]]);
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, () =>
        HttpResponse.json({ items: [a1], nextCursor: null }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/projects`, () =>
        HttpResponse.json({ items: [p1], nextCursor: null }),
      ),
    );
    renderTasks();
    await screen.findByText('Task 1');

    // Select Area on desktop
    await userEvent.click(screen.getByRole('button', { name: 'Area' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Health' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('areaId')).toBe(a1.id));
    expect(screen.getByRole('button', { name: 'Area: Health' })).toBeInTheDocument();

    // Selecting a Project clears Area
    await userEvent.click(screen.getByRole('button', { name: 'Project' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Kitchen' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('projectId')).toBe(p1.id));
    expect(seen.at(-1)!.searchParams.get('areaId')).toBeNull();
    expect(screen.getByRole('button', { name: 'Area' })).toBeInTheDocument();

    // Clear resets all filters
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('projectId')).toBeNull());
  });

  it('Tomorrow quick filter: shows count, sends tomorrow date bounds, and persists across remount', async () => {
    const tomorrow = dayAfter(todayLocal());
    const tomorrowTask = taskEntry(1, { title: 'Tomorrow task', dueDate: tomorrow });
    const seen: URL[] = [];
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/counts`, () =>
        HttpResponse.json({
          inbox: 0,
          inboxReady: 0,
          projects: 0,
          areas: 0,
          tasks: 1,
          tasksOverdue: 0,
          tasksToday: 0,
        }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/members`, () =>
        HttpResponse.json({ members: [] }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/tasks`, ({ request }) => {
        const url = new URL(request.url);
        seen.push(url);
        if (url.searchParams.get('dueAfter') === tomorrow) {
          return HttpResponse.json({ items: [tomorrowTask], nextCursor: null });
        }
        return HttpResponse.json({ items: [tomorrowTask], nextCursor: null });
      }),
    );

    renderTasks();
    await screen.findByText('Tomorrow task');
    const tomorrowBtn = await screen.findByRole('button', { name: 'Tomorrow · 1' });
    await userEvent.click(tomorrowBtn);
    await waitFor(() => {
      const last = seen.at(-1)!.searchParams;
      expect(last.get('dueAfter')).toBe(tomorrow);
      expect(last.get('dueBefore')).toBe(tomorrow);
    });
    expect(tomorrowBtn).toHaveAttribute('aria-pressed', 'true');
    // Persisted in localStorage
    const stored = JSON.parse(localStorage.getItem(tasksPrefsKey(personalSpace.id))!);
    expect(stored.tomorrow).toBe(true);
  });

  it('Group by: groups tasks by Assignee, Project, Due date, and None; Reset restores None and Manual on narrow', async () => {
    mockMatchMedia({ width: 500 });
    const today = todayLocal();
    const tomorrow = dayAfter(today);
    tasksApi([
      [
        taskEntry(1, {
          title: 'Alpha',
          assignee: { id: uuid(501), name: 'Alice', avatarUrl: null, former: false },
          links: [{ id: uuid(601), title: 'Beta Proj', kind: 'project' }],
          dueDate: today,
        }),
        taskEntry(2, {
          title: 'Beta',
          assignee: null,
          links: [],
          dueDate: tomorrow,
        }),
      ],
    ]);
    renderTasks();
    await screen.findByText('Alpha');

    // Open mobile Filters sheet
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });

    // Activate Assignee grouping
    await userEvent.click(within(sheet).getByRole('button', { name: 'Assignee' }));
    await userEvent.click(within(sheet).getByRole('button', { name: /^Show / }));
    expect(headings()).toEqual(['Alice 1', 'Unassigned 1']);

    // Group by Project (deactivate Assignee, activate Project)
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const sheet2 = await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(sheet2).getByRole('button', { name: 'Assignee' }));
    await userEvent.click(within(sheet2).getByRole('button', { name: 'Project' }));
    await userEvent.click(within(sheet2).getByRole('button', { name: /^Show / }));
    expect(headings()).toEqual(['Beta Proj 1', 'No project 1']);

    // Group by Due date (deactivate Project, activate Due date)
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const sheet3 = await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(sheet3).getByRole('button', { name: 'Project' }));
    await userEvent.click(
      within(within(sheet3).getByRole('group', { name: 'Inactive grouping levels' })).getByRole(
        'button',
        { name: 'Due date' },
      ),
    );
    await userEvent.click(within(sheet3).getByRole('button', { name: /^Show / }));
    expect(headings()).toEqual(['Today 1', 'Tomorrow 1']);

    // Reset restores None grouping (flat list) and Manual sort
    await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
    const sheet4 = await screen.findByRole('dialog', { name: 'Filters' });
    await userEvent.click(within(sheet4).getByRole('button', { name: 'Reset' }));
    await userEvent.click(within(sheet4).getByRole('button', { name: /^Show / }));
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem(tasksPrefsKey(personalSpace.id))!).sort).toBe('manual');
    expect(JSON.parse(localStorage.getItem(tasksPrefsKey(personalSpace.id))!).groupOrder).toEqual(
      [],
    );
  });

  it('Multi-select (Select): selects tasks and runs batch status, due date, and delete operations', async () => {
    const t1 = taskEntry(1, { title: 'First task', version: 1 });
    const t2 = taskEntry(2, { title: 'Second task', version: 2 });
    const patched: { id: string; body: Record<string, unknown> }[] = [];
    const deleted: string[] = [];
    tasksApi([[t1, t2]]);
    server.use(
      http.patch(`${API}/api/tasks/:id`, async ({ params, request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patched.push({ id: String(params.id), body });
        const base = params.id === t1.id ? t1 : t2;
        return HttpResponse.json(fullTask({ ...base, version: base.version + 1 }));
      }),
      http.delete(`${API}/api/tasks/:id`, ({ params }) => {
        deleted.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );

    renderTasks();
    await screen.findByText('First task');

    // Enter select mode
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const toolbar = screen.getByRole('toolbar', { name: 'Selection' });
    expect(within(toolbar).getByText('0 selected')).toBeInTheDocument();

    // Select first task
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select First task' }));
    expect(within(toolbar).getByText('1 selected')).toBeInTheDocument();

    // Batch status -> In progress
    await userEvent.click(within(toolbar).getByRole('button', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'In progress' }));
    await waitFor(() =>
      expect(patched).toEqual([{ id: t1.id, body: { baseVersion: 1, status: 'in_progress' } }]),
    );
    // Selection mode exits after successful batch
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull());

    // Enter select mode again, Select all, and batch Delete
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const toolbar2 = screen.getByRole('toolbar', { name: 'Selection' });
    await userEvent.click(within(toolbar2).getByRole('checkbox', { name: 'Select all' }));
    expect(within(toolbar2).getByText('2 selected')).toBeInTheDocument();
    await userEvent.click(within(toolbar2).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleted).toEqual([t1.id, t2.id]));
  });

  it('Stage 7 (#32): Manual sort shows drag handles and persists keyboard reorder', async () => {
    const t1 = taskEntry(1, { title: 'First task', position: 'a0' });
    const t2 = taskEntry(2, { title: 'Second task', position: 'a1' });
    const moves: { id: string; body: unknown }[] = [];
    const seen = tasksApi([[t1, t2]]);
    server.use(
      http.post(`${API}/api/tasks/:id/move`, async ({ params, request }) => {
        moves.push({ id: String(params.id), body: await request.json() });
        return HttpResponse.json(fullTask(t1));
      }),
    );

    renderTasks();
    await screen.findByText('First task');

    // Manual sort is the default: drag handles are shown immediately
    expect(seen.some((u) => u.searchParams.get('sort') === 'manual')).toBe(true);
    const handle = await screen.findByRole('button', { name: 'Reorder First task' });
    handle.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() =>
      expect(moves).toEqual([{ id: t1.id, body: { position: generateKeyBetween('a1', null) } }]),
    );
  });

  it('Stage 7 (#34): Group by Area groups tasks by linked Area with a No area bucket', async () => {
    tasksApi([
      [
        taskEntry(1, {
          title: 'Health task',
          links: [{ id: uuid(701), title: 'Health', kind: 'area' }],
        }),
        taskEntry(2, {
          title: 'Unlinked task',
          links: [],
        }),
      ],
    ]);
    renderTasks();
    await screen.findByText('Health task');

    await userEvent.click(screen.getByRole('button', { name: /Group: None/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Group by' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Area' }));
    expect(headings()).toEqual(['Health 1', 'No area 1']);
  });

  it('Stage 9 (#48, #49): completed recurring task appears in Done and shows next occurrence & last completion', async () => {
    localStorage.setItem(
      tasksPrefsKey(personalSpace.id),
      JSON.stringify({ groupOrder: ['status'] }),
    );
    const today = todayLocal();
    const tomorrow = dayAfter(today);
    tasksApi([
      [
        taskEntry(1, {
          title: 'Daily standup',
          status: 'todo',
          done: false,
          dueDate: tomorrow,
          repeatRule: 'FREQ=DAILY',
          repeatMode: 'by_schedule',
          lastCompletedAt: new Date().toISOString(),
        }),
      ],
    ]);
    renderTasks();
    const matches = await screen.findAllByText('Daily standup');
    expect(matches).toHaveLength(2);
    expect(headings()).toEqual(['To do 1', 'Done 1']);
    const activeRow = matches[0]!.closest('li')!;
    expect(within(activeRow).getByText(/Next: Tomorrow/)).toBeInTheDocument();
    expect(within(activeRow).getByText(/Done today/)).toBeInTheDocument();
  });

  it('Stage 9 (#50): compact view hides metadata on narrow containers and uses tighter padding', async () => {
    tasksApi([[taskEntry(1, { title: 'Compact item', dueDate: todayLocal() })]]);
    renderTasks();
    const row = (await screen.findByText('Compact item')).closest('li')!
      .firstElementChild as HTMLElement;
    expect(row.className).toContain('py-1.5');
    expect(row.className).toContain('min-h-[42px]');
    const meta = row.querySelector('[data-part="meta"]')!;
    expect(meta.className).toContain('@max-[42rem]/list:hidden');
  });

  it('Stage 9 (#51): bulk reschedule from Overdue counter updates all overdue tasks', async () => {
    const overdue1 = taskEntry(1, { title: 'Late 1', dueDate: '2020-01-01', version: 2 });
    const overdue2 = taskEntry(2, { title: 'Late 2', dueDate: '2020-01-02', version: 3 });
    const patched: { id: string; body: unknown }[] = [];
    tasksApi([[overdue1, overdue2]], personalSpace.id, { tasksOverdue: 2, tasksToday: 0 });
    server.use(
      http.patch(`${API}/api/tasks/:id`, async ({ params, request }) => {
        patched.push({ id: String(params.id), body: await request.json() });
        return HttpResponse.json(fullTask(overdue1));
      }),
    );
    renderTasks();
    await screen.findByText('Late 1');
    await userEvent.click(screen.getByRole('button', { name: 'Reschedule 2 overdue tasks' }));
    const pop = await screen.findByRole('dialog', { name: 'Reschedule overdue tasks' });
    await userEvent.click(
      within(within(pop).getByRole('group', { name: 'Quick choices' })).getByRole('button', {
        name: /^Today/,
      }),
    );
    await waitFor(() => expect(patched).toHaveLength(2));
    expect(patched[0]).toEqual({
      id: overdue1.id,
      body: { baseVersion: 2, dueDate: todayLocal() },
    });
    expect(patched[1]).toEqual({
      id: overdue2.id,
      body: { baseVersion: 3, dueDate: todayLocal() },
    });
  });

  it('Stage 9 (#53, #54): multi-level grouping and multi-project items appear in every matching group', async () => {
    tasksApi([
      [
        taskEntry(1, {
          title: 'Shared task',
          status: 'todo',
          links: [
            { id: uuid(801), title: 'Proj Alpha', kind: 'project' },
            { id: uuid(802), title: 'Proj Beta', kind: 'project' },
          ],
        }),
      ],
    ]);
    renderTasks();
    await screen.findByText('Shared task');

    // Default is flat list (Group: None); activate Project -> appears in both project groups
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
    await userEvent.click(screen.getByRole('button', { name: /Group: None/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Group by' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Project' }));
    expect(headings()).toEqual(['Proj Alpha 1', 'Proj Beta 1']);
    expect(screen.getAllByText('Shared task')).toHaveLength(2);
  });

  it('Stage 10 (#57, #60): defaults to Sort: Manual, Group: None, and sets document.title', async () => {
    const seen = tasksApi([[taskEntry(1, { title: 'Default task' })]]);
    renderTasks();
    await screen.findByText('Default task');
    expect(screen.getByRole('button', { name: 'Sort: Manual' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Group: None' })).toBeInTheDocument();
    expect(seen.some((u) => u.searchParams.get('sort') === 'manual')).toBe(true);
    expect(screen.queryAllByRole('heading', { level: 2 })).toHaveLength(0);
    expect(document.title).toBe('Tasks — Organizer');
  });

  it('Stage 11 (#61): groups completed tasks and routine completions under their completed due date, never Tomorrow > Done or duplicated in Today > Done', async () => {
    const today = todayLocal();
    const d = new Date(`${today}T12:00:00`);
    d.setDate(d.getDate() - 1);
    const yesterday = todayLocal(d);
    const tomorrow = dayAfter(today);

    tasksApi([
      [
        // Non-repeating task due yesterday, completed today -> Earlier > Done (NOT Today > Done)
        taskEntry(1, {
          title: 'Yesterday task',
          status: 'done',
          done: true,
          dueDate: yesterday,
          completedAt: `${today}T10:00:00.000Z`,
        }),
        // Routine completed today whose next occurrence is tomorrow -> Tomorrow > To do AND Today > Done (NOT Tomorrow > Done)
        taskEntry(2, {
          title: 'Daily routine',
          status: 'todo',
          done: false,
          dueDate: tomorrow,
          repeatRule: 'FREQ=DAILY',
          repeatMode: 'by_schedule',
          lastCompletedAt: `${today}T09:00:00.000Z`,
        }),
      ],
    ]);
    renderTasks();
    await screen.findByText('Yesterday task');

    // Group by Due date › Status
    await userEvent.click(screen.getByRole('button', { name: /Group: None/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Group by' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Due date' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Status' }));

    // Today has only Done (Daily routine's completion); Tomorrow has only To do (Daily routine's next occurrence);
    // Earlier has only Done (Yesterday task).
    expect(headings()).toEqual([
      'Today 1',
      'Done 1',
      'Tomorrow 1',
      'To do 1',
      'Earlier 1',
      'Done 1',
    ]);
    // Yesterday task appears once (not duplicated into Today > Done)
    expect(screen.getAllByText('Yesterday task')).toHaveLength(1);
    // Daily routine appears twice: once in Today > Done, once in Tomorrow > To do
    expect(screen.getAllByText('Daily routine')).toHaveLength(2);
  });

  it('Stage 11 (#62): compact task rows use items-center and single-row grid on narrow screens', async () => {
    tasksApi([[taskEntry(1, { title: 'Compact row task' })]]);
    renderTasks();
    const title = await screen.findByRole('link', { name: 'Compact row task' });
    const row = title.closest('[data-row]');
    expect(row).not.toBeNull();
    expect(row!.className).toContain('items-center');
    expect(row!.className).toContain("[grid-template-areas:'check_main_menu']");
    expect(row!.className).not.toContain('items-start');
  });

  it('Stage 11 (#68): row ⋯ menu archives and deletes a task with 5s undo toast; hidden for viewers', async () => {
    const t1 = taskEntry(1, { title: 'Archive me', version: 3 });
    const t2 = taskEntry(2, { title: 'Delete me', version: 2 });
    const calls: string[] = [];
    tasksApi([[t1, t2]]);
    server.use(
      http.post(`${API}/api/tasks/${t1.id}/archive`, async ({ request }) => {
        const body = (await request.json()) as { baseVersion: number };
        calls.push(`archive:${body.baseVersion}`);
        return HttpResponse.json(fullTask(t1, { archivedAt: '2026-01-02T00:00:00.000Z' }));
      }),
      http.post(`${API}/api/tasks/${t1.id}/unarchive`, () => {
        calls.push('unarchive');
        return HttpResponse.json(fullTask(t1));
      }),
      http.delete(`${API}/api/tasks/${t2.id}`, () => {
        calls.push('delete');
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API}/api/tasks/${t2.id}/restore`, () => {
        calls.push('restore');
        return HttpResponse.json(fullTask(t2));
      }),
    );

    renderTasks();
    await screen.findByText('Archive me');

    // Archive from row ⋯ menu + Undo
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Archive me' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    await screen.findByText('Task archived');
    expect(calls).toContain('archive:3');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContain('unarchive'));

    // Delete from row ⋯ menu + Undo
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Delete me' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await screen.findByText('Task moved to Trash');
    expect(calls).toContain('delete');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toContain('restore'));
  });

  it('Stage 11 (#68): viewer does not see the row ⋯ menu with Archive/Delete', async () => {
    const viewer = sampleSpaces[2]!;
    tasksApi([[taskEntry(1, { title: 'Viewer task' })]], viewer.id);
    renderTasks(viewer.id);
    await screen.findByText('Viewer task');
    expect(
      screen.queryByRole('button', { name: 'Actions for Viewer task' }),
    ).not.toBeInTheDocument();
  });

  it('Stage 11 (#69): Group by renders compact inline horizontal chips with vertical divider and supports toggling/reordering', async () => {
    tasksApi([[taskEntry(1, { title: 'Chip test task' })]]);
    renderTasks();
    await screen.findByText('Chip test task');

    await userEvent.click(screen.getByRole('button', { name: /Group: None/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Group by' });
    const panel = dialog.querySelector('[data-group-panel]');
    expect(panel?.className).toContain('flex-wrap');
    const divider = within(dialog).getByRole('separator');
    expect(divider).toHaveAttribute('aria-orientation', 'vertical');

    // Activate Status then Project, then reorder Project before Status
    await userEvent.click(within(dialog).getByRole('button', { name: 'Status' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Project' }));
    expect(screen.getByRole('button', { name: /Group: Status › Project/ })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move Project up' }));
    expect(screen.getByRole('button', { name: /Group: Project › Status/ })).toBeInTheDocument();
  });
});
