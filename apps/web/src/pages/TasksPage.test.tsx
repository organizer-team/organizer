import type { TaskListEntry } from '@organizer/shared';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { dayBefore, tasksQuery } from '../api/tasks.ts';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { todayLocal } from '../lib/dates.ts';
import { API, server, testApi } from '../test/msw.ts';
import { fullTask, taskEntry, uuid } from '../test/para-fixtures.ts';
import { TASKS_PREFS_KEY, TasksPage } from './TasksPage.tsx';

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
}

/** Pages of the Tasks view by cursor; every request recorded. */
function tasksApi(pages: TaskListEntry[][], spaceId = personalSpace.id) {
  const seen: URL[] = [];
  server.use(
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
    mine: false,
    hideDone: false,
  };
  it('maps the quick filters to due bounds and the assignee', () => {
    const q = (o: Partial<typeof base>) =>
      Object.fromEntries(new URLSearchParams(tasksQuery({ ...base, ...o }, null, '2027-03-01')));
    expect(q({})).toEqual({ sort: 'due', order: 'asc', includeDone: 'true', limit: '100' });
    expect(q({ overdue: true })).toMatchObject({
      dueBefore: '2027-02-28',
      status: 'todo,in_progress',
    });
    expect(q({ overdue: true, hideDone: false }).status).toBe('todo,in_progress');
    expect(q({ today: true }).status).toBeUndefined();
    expect(q({ today: true })).toMatchObject({ dueAfter: '2027-03-01', dueBefore: '2027-03-01' });
    expect(q({ overdue: true, today: true })).toMatchObject({ dueBefore: '2027-03-01' });
    expect(q({ mine: true }).assignee).toBe('me');
    expect(q({ hideDone: true }).includeDone).toBeUndefined();
    expect(dayBefore('2027-01-01')).toBe('2026-12-31');
  });
});

describe('Tasks screen', () => {
  it('group headers follow the status, also across pages (no repeated header)', async () => {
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

  it('sort, direction, Hide done and view are stored; quick filters change the request', async () => {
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
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'updated');
    expect(screen.getByRole('button', { name: 'Direction: Newest' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Hide done' }));
    await userEvent.click(screen.getByRole('button', { name: 'With descriptions' }));
    expect(screen.getByText('Bring the receipt')).toHaveClass('line-clamp-2');
    // the project chip replaces the home chip; a task without links shows its home
    expect(screen.getByRole('link', { name: 'Kitchen' })).toHaveAttribute(
      'href',
      `/s/${personalSpace.id}/projects/${uuid(1001)}`,
    );
    expect(screen.getAllByText('Inbox')).toHaveLength(1);
    expect(screen.queryByText('Resources')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Assigned to me' }));
    await waitFor(() => expect(seen.at(-1)!.searchParams.get('assignee')).toBe('me'));
    const last = seen.at(-1)!.searchParams;
    expect(last.get('sort')).toBe('updated');
    expect(last.get('order')).toBe('desc');
    expect(last.get('includeDone')).toBeNull();
    expect(JSON.parse(localStorage.getItem(TASKS_PREFS_KEY)!)).toEqual({
      sort: 'updated',
      order: 'desc',
      hideDone: true,
      view: 'descriptions',
    });
  });

  it('overdue due dates in the danger colour', async () => {
    tasksApi([[taskEntry(1, { dueDate: '2020-01-02' })]]);
    renderTasks();
    expect(await screen.findByText(/Overdue · /)).toHaveClass('text-danger');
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
    server.use(
      http.post(`${API}/api/tasks/${t.id}/complete`, async ({ request }) => {
        completes.push(await request.json());
        return HttpResponse.json({
          task: fullTask(t, { version: 5, dueDate: '2027-01-08' }),
          completion: {
            id: cid,
            completedAt: '2027-01-01T10:00:00.000Z',
            completedBy: null,
            dueDate: null,
            nextDueDate: '2027-01-08',
          },
        });
      }),
      http.post(`${API}/api/tasks/${t.id}/completions/${cid}/undo`, async ({ request }) => {
        undone = await request.json();
        return HttpResponse.json(fullTask(t, { version: 6 }));
      }),
    );
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    await waitFor(() => expect(completes).toEqual([{ baseVersion: 4, completedOn: todayLocal() }]));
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
        return HttpResponse.json({ task: fullTask(t, { version: 2 }), completion: null });
      }),
    );
    renderTasks();
    await userEvent.click(await screen.findByRole('checkbox', { name: 'Done: Task 1' }));
    const dialog = await screen.findByRole('dialog', { name: 'Next due date' });
    expect(completes).toEqual([]);
    fireEvent.change(within(dialog).getByLabelText('Next due date'), {
      target: { value: '2030-05-06' },
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    await waitFor(() =>
      expect(completes).toEqual([
        { baseVersion: 1, completedOn: todayLocal(), nextDueDate: '2030-05-06' },
      ]),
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
