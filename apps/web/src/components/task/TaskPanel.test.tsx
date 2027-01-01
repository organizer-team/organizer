import type { Task, TaskListEntry, TaskLogEntry } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../../App.tsx';
import { entityKey } from '../../api/keys.ts';
import {
  fakeApi,
  personalSpace,
  sampleMe,
  sampleSpaces,
  seededQueryClient,
} from '../../fixtures.ts';
import { formatWeekdayDate, todayLocal } from '../../lib/dates.ts';
import { plain } from '../../lib/format.ts';
import { addDays } from '../../lib/time.ts';
import { quickDueDates } from '../ui/date-picker.tsx';
import { setToastNavigator } from '../../lib/toast.ts';
import { AreaPage, ProjectPage } from '../../pages/ContainerPage.tsx';
import { TasksPage } from '../../pages/TasksPage.tsx';
import { API, server, testApi } from '../../test/msw.ts';
import { area, fullTask, project, taskEntry, uuid } from '../../test/para-fixtures.ts';
import { newTaskPath, panelBase, TaskPanelRoute } from './PanelLayout.tsx';
import { createdLine, lastDoneWhen } from './TaskPanel.tsx';
import { chooseOption, listboxOf } from '../../test/select.ts';
import { sampleEvent } from '../../test/event-fixtures.ts';
import { eventItem } from '../../test/storage-fixtures.ts';

const S = personalSpace.id;
const OTHER = '00000000-0000-4000-8000-0000000000bb';

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** An in-memory task store behind MSW: GET/PATCH/complete/create, the Tasks list, links, members. */
function taskServer(initial: Task[], spaceId = S, completions: TaskLogEntry[] = []) {
  const store = new Map(initial.map((t) => [t.id, t]));
  const calls: Call[] = [];
  const record = async (request: Request) => {
    const body = await request
      .clone()
      .json()
      .catch(() => null);
    calls.push({ method: request.method, path: new URL(request.url).pathname, body });
    return body as Record<string, unknown>;
  };
  const entry = (t: Task): TaskListEntry => ({
    ...taskEntry(0),
    id: t.id,
    title: t.title,
    status: t.status,
    done: t.done,
    dueDate: t.dueDate,
    repeatRule: t.repeatRule,
    repeatMode: t.repeatMode,
    version: t.version,
  });
  let created = 0;
  server.use(
    http.get(`${API}/api/spaces/${spaceId}/tasks`, () =>
      HttpResponse.json({ items: [...store.values()].map(entry), nextCursor: null }),
    ),
    // the Tasks screen's Project filter
    http.get(`${API}/api/spaces/${spaceId}/projects`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
    http.get(`${API}/api/spaces/${spaceId}/counts`, () =>
      HttpResponse.json({ inbox: 0, inboxReady: 0, projects: 0, areas: 0, tasks: 0 }),
    ),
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
          { userId: OTHER, name: 'Sam Lee', email: 's@x.test', avatarUrl: null, role: 'editor' },
        ],
      }),
    ),
    http.get(`${API}/api/tasks/:id/links`, () =>
      HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
    ),
    http.get(`${API}/api/tasks/:id/log`, () =>
      HttpResponse.json({
        entries: completions,
        nextCursor: null,
        stats: {
          completions: completions.length,
          lastCompletedAt: completions[0]?.occurredAt ?? null,
          totalSeconds: 0,
          unlinkedSeconds: 0,
        },
      }),
    ),
    http.get(`${API}/api/tasks/:id`, ({ params }) => {
      const t = store.get(params.id as string);
      return t ? HttpResponse.json(t) : HttpResponse.json({ error: 'not_found' }, { status: 404 });
    }),
    http.patch(`${API}/api/tasks/:id`, async ({ request, params }) => {
      const body = await record(request);
      const t = store.get(params.id as string)!;
      const fields = { ...body };
      delete fields.baseVersion;
      delete fields.today;
      const next = {
        ...t,
        ...fields,
        done: (fields.status ?? t.status) === 'done',
        version: t.version + 1,
      } as Task;
      store.set(t.id, next);
      return HttpResponse.json(next);
    }),
    http.post(`${API}/api/tasks/:id/complete`, async ({ request, params }) => {
      await record(request);
      const t = store.get(params.id as string)!;
      const next = { ...t, version: t.version + 1 };
      store.set(t.id, next);
      return HttpResponse.json({
        task: next,
        entry: {
          id: uuid(7100),
          spaceId,
          taskId: t.id,
          kind: 'completion',
          userId: sampleMe.id,
          occurredAt: new Date().toISOString(),
          source: null,
          startedAt: null,
          endedAt: null,
          durationSeconds: null,
          eventId: null,
          completionId: null,
          fromStatus: null,
          toStatus: null,
          dueDate: t.dueDate,
          nextDueDate: null,
          taskVersion: next.version,
          voidedAt: null,
          voidedBy: null,
          note: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      });
    }),
    http.post(`${API}/api/tasks/:id/close-period`, async ({ request, params }) => {
      await record(request);
      const t = store.get(params.id as string)!;
      const next = { ...t, version: t.version + 1 };
      store.set(t.id, next);
      return HttpResponse.json({
        task: next,
        entry: {
          id: uuid(7101),
          spaceId,
          taskId: t.id,
          kind: 'period_closed',
          userId: sampleMe.id,
          occurredAt: new Date().toISOString(),
          source: null,
          startedAt: null,
          endedAt: null,
          durationSeconds: null,
          eventId: null,
          completionId: null,
          fromStatus: null,
          toStatus: null,
          dueDate: t.dueDate,
          nextDueDate: null,
          taskVersion: next.version,
          voidedAt: null,
          voidedBy: null,
          note: '',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      });
    }),
    http.post(`${API}/api/tasks`, async ({ request }) => {
      const body = await record(request);
      created += 1;
      const t = fullTask(taskEntry(900 + created, { title: body.title as string }));
      store.set(t.id, t);
      return HttpResponse.json(t, { status: 201 });
    }),
  );
  return { store, calls };
}

function renderAt(path: string) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const qc = seededQueryClient();
  const panel = [{ path: 'tasks/:taskId', element: <TaskPanelRoute /> }];
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/tasks',
        element: <TasksPage />,
        children: [{ path: ':taskId', element: <TaskPanelRoute /> }],
      },
      { path: '/s/:spaceId/projects/:id', element: <ProjectPage />, children: panel },
      { path: '/s/:spaceId/areas/:id', element: <AreaPage />, children: panel },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <AppProviders api={api} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router, qc };
}

const t1 = () => fullTask(taskEntry(1), { description: '' });
const t2 = () => fullTask(taskEntry(2));
const panel = () => screen.findByRole('dialog', { name: 'Task details' });
const titleBox = async () => within(await panel()).findByLabelText('Title');

describe('panel fields (2026-12-29)', () => {
  it('bare fields: the panel body scopes them; the title is a growing one-line field', async () => {
    taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    const body = title.closest('[data-panel-fields]');
    expect(body).not.toBeNull();
    for (const name of ['Assignee'])
      expect(within(body as HTMLElement).getByRole('combobox', { name })).toHaveAttribute(
        'data-control',
        'field',
      );
    expect(title.tagName).toBe('TEXTAREA');
    expect(title).toHaveClass('field-sizing-content', 'overflow-hidden');
    // the Due text starts on the content edge like the other values
    expect(within(body as HTMLElement).getByTestId('due-text')).toHaveClass('left-0');
    // a minimum height near the filled layout's, so the panel does not jump while it loads
    expect(screen.getByRole('dialog', { name: 'Task details' })).toHaveClass(
      'min-h-[min(560px,calc(100dvh-3rem))]',
    );
  });
});

describe('panel routing', () => {
  it('helpers: the panel base and where the global Add opens', () => {
    expect(panelBase(`/s/${S}/tasks/abc`)).toBe(`/s/${S}/tasks`);
    expect(panelBase(`/s/${S}/projects/p1/tasks/abc`)).toBe(`/s/${S}/projects/p1`);
    expect(newTaskPath(`/s/${S}/projects/p1`, S)).toBe(`/s/${S}/projects/p1/tasks/new`);
    expect(newTaskPath(`/s/${S}/tasks/x`, S)).toBe(`/s/${S}/tasks/new`);
    expect(newTaskPath(`/s/${S}/inbox`, S)).toBe(`/s/${S}/tasks/new`);
  });

  it('opens from a row, swaps to another task without leaving the list, Back closes', async () => {
    // the panel is a modal sheet (2026-12-29): the list under it is inert, so the swap is a
    // replacing navigation (what a row's link does from the list)
    taskServer([t1(), t2()]);
    const { router } = renderAt(`/s/${S}/tasks`);
    await userEvent.click(await screen.findByRole('link', { name: 'Task 1' }));
    expect(await titleBox()).toHaveValue('Task 1');
    expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${t1().id}`);
    // focus moved into the panel
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Task details' })).toHaveFocus());
    expect(screen.getByRole('link', { name: 'Task 2', hidden: true })).toBeInTheDocument();
    await act(() => router.navigate(`/s/${S}/tasks/${t2().id}`, { replace: true }));
    await waitFor(async () => expect(await titleBox()).toHaveValue('Task 2'));
    expect(screen.getByRole('region', { name: 'Tasks', hidden: true })).toBeInTheDocument();
    // the swap replaced the entry: one Back closes the panel
    await act(() => router.navigate(-1));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull());
    expect(router.state.location.pathname).toBe(`/s/${S}/tasks`);
  });

  it('a direct link opens the list with the panel; Close goes to the list', async () => {
    taskServer([t1(), t2()]);
    const { router } = renderAt(`/s/${S}/tasks/${t1().id}`);
    expect(await titleBox()).toHaveValue('Task 1');
    // the list is under the modal sheet (inert while it is open)
    expect(await screen.findByRole('link', { name: 'Task 2', hidden: true })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close task' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks`));
  });

  it('Esc closes the panel and focus returns to the row', async () => {
    taskServer([t1()]);
    renderAt(`/s/${S}/tasks`);
    await userEvent.click(await screen.findByRole('link', { name: 'Task 1' }));
    await waitFor(async () => expect(await panel()).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('link', { name: 'Task 1' })).toHaveFocus());
  });

  it('the card is a modal sheet: a click on the scrim closes it; Tab stays inside', async () => {
    taskServer([t1()]);
    const { router } = renderAt(`/s/${S}/tasks/${t1().id}`);
    const sheet = await panel();
    expect(sheet).toHaveAttribute('aria-modal', 'true');
    await titleBox();
    for (let i = 0; i < 30; i += 1) {
      await userEvent.tab();
      expect(sheet.contains(document.activeElement)).toBe(true);
    }
    await userEvent.click(screen.getByTestId('sheet-scrim'));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks`));
  });

  it.each([
    ['trashed', 'This item is in the trash'],
    ['no_access', 'You don’t have access to this item'],
    ['purged', 'This item no longer exists'],
  ])('not available (%s): the ON-05 message instead of fields', async (status, text) => {
    taskServer([]);
    const missing = uuid(3999);
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [
            status === 'trashed'
              ? { id: missing, status, type: 'task', title: 'Gone', spaceId: S }
              : { id: missing, status },
          ],
        }),
      ),
    );
    renderAt(`/s/${S}/tasks/${missing}`);
    expect(await within(await panel()).findByText(text)).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
    if (status === 'trashed')
      expect(await screen.findByRole('link', { name: 'Open in trash' })).toHaveAttribute(
        'href',
        `/s/${S}/trash`,
      );
  });
});

describe('autosave per field', () => {
  it('title: Enter saves with the base version; Esc reverts without a request', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.clear(title);
    await userEvent.type(title, 'Renamed{Enter}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${t1().id}`,
        body: { baseVersion: 1, title: 'Renamed' },
      }),
    );
    await waitFor(() => expect(title).toHaveValue('Renamed'));
    await userEvent.click(title);
    await userEvent.type(title, ' more');
    await userEvent.keyboard('{Escape}');
    expect(title).toHaveValue('Renamed');
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    // the panel is still open: Esc in the title only reverted
    expect(screen.getByRole('dialog', { name: 'Task details' })).toBeInTheDocument();
  });

  it('title: an empty title is refused', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.clear(title);
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('A title is required');
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
  });

  it('description: saved 1 s after the last keystroke, with Saving… / Saved', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const box = await within(await panel()).findByLabelText('Description');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'Line 1' } });
    fireEvent.change(box, { target: { value: 'Line 1\nhttps://example.com/x' } });
    await new Promise((r) => setTimeout(r, 400));
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${t1().id}`,
        body: { baseVersion: 1, description: 'Line 1\nhttps://example.com/x' },
      }),
    );
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1);
    // more typing saves again with the version of our own save (no self-conflict)
    fireEvent.change(box, { target: { value: 'Line 2' } });
    fireEvent.blur(box);
    await waitFor(() =>
      expect(calls.at(-1)).toEqual({
        method: 'PATCH',
        path: `/api/tasks/${t1().id}`,
        body: { baseVersion: 2, description: 'Line 2' },
      }),
    );
  });

  it('description: blur saves at once; URLs become links, no HTML is rendered', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const box = await within(await panel()).findByLabelText('Description');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'See https://example.com/a. <b>bold</b>' } });
    fireEvent.blur(box);
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1));
    const link = await screen.findByRole('link', { name: 'https://example.com/a' });
    expect(link).toHaveAttribute('href', 'https://example.com/a');
    expect(screen.getByTestId('task-description').querySelector('b')).toBeNull();
    expect(screen.getByTestId('task-description')).toHaveTextContent('<b>bold</b>');
  });

  it('status, due date and assignee save at once, each its own PATCH', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'In progress' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Not now' }));
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({ baseVersion: 1, status: 'in_progress' }),
    );
    const due = within(p).getByLabelText('Due');
    fireEvent.change(due, { target: { value: '2030-01-02' } });
    fireEvent.blur(due);
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({ baseVersion: 2, dueDate: '2030-01-02' }),
    );
    // the field shows "Wed 2 Jan 2030" over the native date text (TaskDetail.dc.html)
    await waitFor(() =>
      expect(within(p).getByTestId('due-text')).toHaveTextContent(/^\S+ 2 Jan 2030$/),
    );
    const assignee = within(p).getByLabelText('Assignee');
    await waitFor(() =>
      expect(within(listboxOf(assignee)).getByRole('option', { name: 'Sam Lee', hidden: true })),
    );
    await chooseOption(assignee, 'Sam Lee');
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ baseVersion: 3, assigneeId: OTHER }));
  });

  it('409 on the title: the typed title stays, "Not saved — Retry" or "Use theirs"', async () => {
    const { store, calls } = taskServer([t1()]);
    const current = { ...t1(), title: 'Their title', version: 2, updatedBy: OTHER };
    let conflict = true;
    server.use(
      http.patch(`${API}/api/tasks/:id`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
        if (conflict) {
          store.set(current.id, current);
          return HttpResponse.json(
            { error: 'conflict', current, conflictingFields: ['title'] },
            { status: 409 },
          );
        }
        const saved = { ...current, title: body.title as string, version: 3 };
        store.set(current.id, saved);
        return HttpResponse.json(saved);
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine{Enter}');
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    expect(await screen.findByText('Not saved —')).toBeInTheDocument();
    expect(title).toHaveValue('Mine');
    // a refetch of the task does not replace the typed title
    await waitFor(() => expect(store.get(t1().id)?.version).toBe(2));
    expect(title).toHaveValue('Mine');
    conflict = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry saving the title' }));
    await waitFor(() => expect(calls.at(-1)?.body).toEqual({ baseVersion: 2, title: 'Mine' }));
    await waitFor(() => expect(screen.queryByText('Not saved —')).toBeNull());
    expect(title).toHaveValue('Mine');
  });

  it('closing while "Not saved" is shown asks "Discard unsaved text?"; Cancel keeps the panel', async () => {
    const { store } = taskServer([t1()]);
    const current = { ...t1(), title: 'Their title', version: 2, updatedBy: OTHER };
    server.use(
      http.patch(`${API}/api/tasks/:id`, () => {
        store.set(current.id, current);
        return HttpResponse.json(
          { error: 'conflict', current, conflictingFields: ['title'] },
          { status: 409 },
        );
      }),
    );
    const { router } = renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine{Enter}');
    expect(await screen.findByText('Not saved —')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Close task' }));
    const ask = await screen.findByRole('dialog', { name: 'Discard unsaved text?' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Discard unsaved text?' })).toBeNull(),
    );
    expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${t1().id}`);
    expect(title).toHaveValue('Mine');
    await userEvent.click(screen.getByRole('button', { name: 'Close task' }));
    const again = await screen.findByRole('dialog', { name: 'Discard unsaved text?' });
    await userEvent.click(within(again).getByRole('button', { name: 'Discard' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks`));
  });

  it('closing without "Not saved" asks nothing', async () => {
    taskServer([t1()]);
    const { router } = renderAt(`/s/${S}/tasks/${t1().id}`);
    await titleBox();
    await userEvent.click(screen.getByRole('button', { name: 'Close task' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks`));
    expect(screen.queryByRole('dialog', { name: 'Discard unsaved text?' })).toBeNull();
  });

  it('409 on the title, "Use theirs": the server title replaces the typed one', async () => {
    const { store } = taskServer([t1()]);
    const current = { ...t1(), title: 'Their title', version: 2, updatedBy: OTHER };
    server.use(
      http.patch(`${API}/api/tasks/:id`, () => {
        store.set(current.id, current);
        return HttpResponse.json(
          { error: 'conflict', current, conflictingFields: ['title'] },
          { status: 409 },
        );
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine{Enter}');
    await screen.findByText('Not saved —');
    // a plain focus and blur of the refused title sends nothing and keeps "Not saved"
    let patches = 0;
    server.use(
      http.patch(`${API}/api/tasks/:id`, () => {
        patches += 1;
        return HttpResponse.json(
          { error: 'conflict', current, conflictingFields: ['title'] },
          {
            status: 409,
          },
        );
      }),
    );
    await userEvent.click(title);
    expect(title).toHaveValue('Mine');
    await userEvent.tab();
    expect(patches).toBe(0);
    expect(screen.getByText('Not saved —')).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'Use theirs for the title' }));
    expect(title).toHaveValue('Their title');
    expect(screen.queryByText('Not saved —')).toBeNull();
  });

  it('a failed description save keeps the text: Not saved — Retry, or Use theirs', async () => {
    const { store, calls } = taskServer([{ ...t1(), description: 'Old' }]);
    let fail = true;
    server.use(
      http.patch(`${API}/api/tasks/:id`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
        if (fail) return HttpResponse.json({ error: 'internal_error' }, { status: 500 });
        const saved = {
          ...store.get(t1().id)!,
          description: body.description as string,
          version: 2,
        };
        store.set(saved.id, saved);
        return HttpResponse.json(saved);
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'Edit description' }));
    const box = within(p).getByLabelText('Description');
    fireEvent.change(box, { target: { value: 'My long text' } });
    fireEvent.blur(box);
    expect(await within(p).findByText('Not saved —')).toBeInTheDocument();
    expect(within(p).getByTestId('task-description')).toHaveTextContent('My long text');
    // more typing does not save by itself while unsaved
    const n = calls.filter((c) => c.method === 'PATCH').length;
    await userEvent.click(within(p).getByTestId('task-description'));
    fireEvent.change(within(p).getByLabelText('Description'), {
      target: { value: 'My long text!' },
    });
    fireEvent.blur(within(p).getByLabelText('Description'));
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(n);
    fail = false;
    await userEvent.click(within(p).getByRole('button', { name: 'Retry saving the description' }));
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({ baseVersion: 1, description: 'My long text!' }),
    );
    expect(await within(p).findByText('Saved')).toBeInTheDocument();
    expect(within(p).queryByText('Not saved —')).toBeNull();
  });

  it('a conflicting description save: Use theirs shows the server text', async () => {
    const { store } = taskServer([{ ...t1(), description: 'Old' }]);
    const current = { ...t1(), description: 'Theirs', version: 2, updatedBy: OTHER };
    server.use(
      http.patch(`${API}/api/tasks/:id`, () => {
        store.set(current.id, current);
        return HttpResponse.json(
          { error: 'conflict', current, conflictingFields: ['description'] },
          { status: 409 },
        );
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: 'Edit description' }));
    const box = within(p).getByLabelText('Description');
    fireEvent.change(box, { target: { value: 'Mine' } });
    fireEvent.blur(box);
    await within(p).findByText('Not saved —');
    expect(within(p).getByTestId('task-description')).toHaveTextContent('Mine');
    await userEvent.click(
      within(p).getByRole('button', { name: 'Use theirs for the description' }),
    );
    expect(within(p).getByTestId('task-description')).toHaveTextContent('Theirs');
    expect(within(p).queryByText('Not saved —')).toBeNull();
  });

  it('a live update does not overwrite a focused field; on blur the fresh value with a hint', async () => {
    const { store } = taskServer([t1()]);
    const { qc } = renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.click(title);
    store.set(t1().id, { ...t1(), title: 'Remote', version: 2, updatedBy: OTHER });
    await act(() => qc.invalidateQueries({ queryKey: entityKey('task', t1().id) }));
    await waitFor(() => expect(qc.getQueryData<Task>(entityKey('task', t1().id))?.version).toBe(2));
    expect(title).toHaveValue('Task 1');
    fireEvent.blur(title);
    await waitFor(() => expect(title).toHaveValue('Remote'));
    expect(screen.getByText('Changed by Sam Lee')).toBeInTheDocument();
  });

  it('viewer: read only, the menu has only Copy link', async () => {
    const viewer = sampleSpaces[2]!;
    taskServer([{ ...t1(), spaceId: viewer.id, description: 'Read https://x.test' }], viewer.id);
    renderAt(`/s/${viewer.id}/tasks/${t1().id}`);
    const title = await titleBox();
    expect(title).toHaveAttribute('readonly');
    const p = await panel();
    expect(within(p).getByRole('button', { name: 'To do' })).toBeDisabled();
    expect(within(p).getByLabelText('Due')).toBeDisabled();
    await userEvent.click(within(p).getByRole('button', { name: /Actions for/ }));
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
      'Copy link',
    ]);
    await userEvent.keyboard('{Escape}');
    expect(within(p).queryByRole('button', { name: 'Edit description' })).toBeNull();
    expect(within(p).queryByRole('button', { name: /^Repeat/ })).toBeNull();
    expect(within(p).getByRole('link', { name: 'https://x.test' })).toBeInTheDocument();
  });

  it('Done on an "Ask me" routine asks for the next date first, then completes', async () => {
    const routine = fullTask(taskEntry(1, { repeatRule: 'FREQ=DAILY', repeatMode: 'ask' }), {
      dueDate: '2030-01-01',
    });
    const { calls } = taskServer([routine]);
    renderAt(`/s/${S}/tasks/${routine.id}`);
    await userEvent.click(await within(await panel()).findByRole('button', { name: 'Done' }));
    const dialog = await screen.findByRole('dialog', { name: 'Next due date' });
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole('radio', { name: /Pick a date/ }));
    const field = within(dialog).getByRole('textbox', { name: 'Next due date' });
    fireEvent.change(field, { target: { value: '2030-02-01' } });
    fireEvent.blur(field);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Complete' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/tasks/${routine.id}/close-period`,
        body: { baseVersion: 1, nextDue: '2030-02-01' },
      }),
    );
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });
});

describe('repeat editor in the panel', () => {
  const due = () => fullTask(taskEntry(1), { dueDate: '2030-01-18' }); // a Friday, the third

  it('Monthly "on the third Friday": Save sends the whole rule in one PATCH', async () => {
    const { calls } = taskServer([due()]);
    renderAt(`/s/${S}/tasks/${due().id}`);
    await userEvent.click(
      await within(await panel()).findByRole('button', { name: 'Repeat: Does not repeat' }),
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Monthly' }));
    await userEvent.click(screen.getByRole('radio', { name: 'On the third Friday' }));
    const preview = screen.getByRole('region', { name: 'Next due dates' });
    expect(
      within(preview)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(['18\u00a0Jan\u00a02030', '15\u00a0Feb\u00a02030', '15\u00a0Mar\u00a02030']);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${due().id}`,
        body: {
          baseVersion: 1,
          repeatRule: 'FREQ=MONTHLY;BYDAY=3FR',
          repeatMode: 'by_schedule',
          repeatStart: '2030-01-18',
          today: todayLocal(),
        },
      }),
    );
    expect(
      await screen.findByRole('button', { name: 'Repeat: Monthly on the third Fri' }),
    ).toBeInTheDocument();
  });

  it('Cancel without Done discards the draft', async () => {
    const { calls } = taskServer([due()]);
    renderAt(`/s/${S}/tasks/${due().id}`);
    await userEvent.click(
      await within(await panel()).findByRole('button', { name: 'Repeat: Does not repeat' }),
    );
    await userEvent.click(screen.getByRole('radio', { name: 'Daily' }));
    const editor = screen.getByRole('dialog', { name: 'Repeat' });
    await userEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByRole('button', { name: 'Repeat: Does not repeat' }),
    ).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('opens as a popover by its field; Esc closes the popover first, then the sheet', async () => {
    const { calls } = taskServer([due()]);
    const { router } = renderAt(`/s/${S}/tasks/${due().id}`);
    const button = await within(await panel()).findByRole('button', {
      name: 'Repeat: Does not repeat',
    });
    await userEvent.click(button);
    const pop = screen.getByRole('dialog', { name: 'Repeat' });
    expect(within(await panel()).getByLabelText('Title')).toBeInTheDocument();
    await waitFor(() => expect(pop.contains(document.activeElement)).toBe(true));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Repeat' })).toBeNull());
    expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${due().id}`);
    await waitFor(() => expect(button).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks`));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });

  it('None on a routine stops repeating', async () => {
    const routine = fullTask(taskEntry(1, { repeatRule: 'FREQ=WEEKLY;BYDAY=MO' }), {
      dueDate: '2030-01-07',
    });
    const { calls } = taskServer([routine]);
    renderAt(`/s/${S}/tasks/${routine.id}`);
    await userEvent.click(
      await within(await panel()).findByRole('button', { name: 'Repeat: Weekly on Mon' }),
    );
    await userEvent.click(screen.getByRole('radio', { name: 'None' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({
        baseVersion: 1,
        repeatRule: null,
        repeatMode: 'by_schedule',
        today: todayLocal(),
      }),
    );
  });
});

describe('link editor', () => {
  it('lists projects and areas with search; each checkbox links or unlinks at once', async () => {
    const { calls } = taskServer([t1()]);
    const p1 = project(1);
    const a1 = area(1);
    let linked = false;
    server.use(
      http.get(`${API}/api/tasks/:id/links`, () =>
        HttpResponse.json({
          home: { type: 'inbox', folderPath: [] },
          projects: linked
            ? [
                {
                  linkId: uuid(7001),
                  position: 'a0',
                  id: p1.id,
                  title: p1.title,
                  type: 'project',
                  status: 'active',
                  archived: false,
                },
              ]
            : [],
          areas: [],
        }),
      ),
      http.get(`${API}/api/spaces/${S}/projects`, () =>
        HttpResponse.json({ items: [p1], nextCursor: null }),
      ),
      http.get(`${API}/api/spaces/${S}/areas`, () =>
        HttpResponse.json({ items: [a1], nextCursor: null }),
      ),
      http.post(`${API}/api/links`, async ({ request }) => {
        calls.push({ method: 'POST', path: '/api/links', body: await request.json() });
        linked = true;
        return HttpResponse.json(
          {
            id: uuid(7001),
            spaceId: S,
            from: { type: 'project', id: p1.id },
            to: { type: 'task', id: t1().id },
            position: 'a0',
          },
          { status: 201 },
        );
      }),
      http.delete(`${API}/api/links/:id`, ({ params }) => {
        calls.push({ method: 'DELETE', path: `/api/links/${params.id as string}`, body: null });
        linked = false;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    await userEvent.click(await within(await panel()).findByRole('button', { name: 'Add link' }));
    const box = await screen.findByRole('checkbox', { name: /Project 1/ });
    expect(screen.getByRole('checkbox', { name: /Area 1/ })).toBeInTheDocument();
    // not linked yet: grouped under Projects and Areas (TaskLink.dc.html)
    expect(
      within(screen.getByRole('region', { name: 'Projects' })).getByRole('checkbox', {
        name: /Project 1/,
      }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Areas' })).getByRole('checkbox', {
        name: /Area 1/,
      }),
    ).toBeInTheDocument();
    expect(screen.getByPlaceholderText('Link to project or area…')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Search projects and areas'), 'area');
    expect(screen.queryByRole('checkbox', { name: /Project 1/ })).toBeNull();
    await userEvent.clear(screen.getByLabelText('Search projects and areas'));
    await userEvent.click(screen.getByRole('checkbox', { name: /Project 1/ }));
    expect(box).toBeDefined();
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/links',
        body: { from: { type: 'project', id: p1.id }, to: { type: 'task', id: t1().id } },
      }),
    );
    // now linked: a chip with ✕ (the one multi-select picker, decision 6) and the box checked;
    // the chip's ✕ removes the link
    const chip = await screen.findByRole('button', { name: 'Remove Project 1' });
    const checked = screen.getByRole('checkbox', { name: /Project 1/ });
    await waitFor(() => expect(checked).toBeEnabled());
    expect(checked).toBeChecked();
    await userEvent.click(chip);
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'DELETE',
        path: `/api/links/${uuid(7001)}`,
        body: null,
      }),
    );
  });
});

describe('quick add', () => {
  it('Enter creates, clears the row and shows the task at once', async () => {
    const { calls } = taskServer([t1()]);
    // the POST answers only when the test says so: the row must show before that
    let answer!: () => void;
    let created = false;
    const answered = new Promise<void>((r) => (answer = r)).then(() => {
      created = true;
    });
    server.use(
      http.post(`${API}/api/tasks`, async ({ request }) => {
        calls.push({ method: 'POST', path: '/api/tasks', body: await request.json() });
        await answered;
        return HttpResponse.json(fullTask(taskEntry(50, { title: 'Buy milk' })), { status: 201 });
      }),
    );
    renderAt(`/s/${S}/tasks`);
    await screen.findByRole('link', { name: 'Task 1' });
    const input = screen.getByLabelText('Add task');
    await userEvent.type(input, 'Buy milk{Enter}');
    expect(input).toHaveValue('');
    // the row is shown while the server has not answered yet (optimistic)
    expect(await screen.findByText('Buy milk')).toBeInTheDocument();
    expect(created).toBe(false);
    answer();
    await waitFor(() => expect(created).toBe(true));
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/api/tasks',
      body: { spaceId: S, title: 'Buy milk' },
    });
  });

  it('Shift+Enter creates and opens the panel', async () => {
    taskServer([t1()]);
    const { router } = renderAt(`/s/${S}/tasks`);
    await screen.findByRole('link', { name: 'Task 1' });
    await userEvent.type(screen.getByLabelText('Add task'), 'Plan trip{Shift>}{Enter}{/Shift}');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${taskEntry(901).id}`),
    );
    expect(await titleBox()).toHaveValue('Plan trip');
  });

  it('with the Today filter the task is due today', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks`);
    await userEvent.click(await screen.findByRole('button', { name: 'Today' }));
    await userEvent.type(screen.getByLabelText('Add task'), 'Call{Enter}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/tasks',
        body: { spaceId: S, title: 'Call', dueDate: todayLocal() },
      }),
    );
  });

  it('on a project page the task is linked (stored in Tasks)', async () => {
    const { calls } = taskServer([]);
    const p = project(1);
    server.use(
      http.get(`${API}/api/projects/${p.id}`, () => HttpResponse.json(p)),
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({ areas: [], items: [], hiddenArchivedCount: 0 }),
      ),
    );
    renderAt(`/s/${S}/projects/${p.id}`);
    const tasks = await screen.findByRole('region', { name: 'Tasks' });
    await userEvent.type(within(tasks).getByLabelText('Add task'), 'Book{Enter}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/tasks',
        body: { spaceId: S, title: 'Book', linkTo: [{ type: 'project', id: p.id }] },
      }),
    );
  });

  it('an error rolls the row back with the toast and gives the text back', async () => {
    taskServer([t1()]);
    // the server answers only after the test saw the optimistic row (a fixed delay raced it)
    let fail!: () => void;
    const failing = new Promise<void>((r) => (fail = r));
    server.use(
      http.post(`${API}/api/tasks`, async () => {
        await failing;
        return HttpResponse.json({ error: 'internal_error' }, { status: 500 });
      }),
    );
    renderAt(`/s/${S}/tasks`);
    await screen.findByRole('link', { name: 'Task 1' });
    const input = screen.getByLabelText('Add task');
    await userEvent.type(input, 'Oops{Enter}');
    expect(await screen.findByText('Oops')).toBeInTheDocument();
    fail();
    expect(await screen.findByText('Couldn’t update. Try again')).toBeInTheDocument();
    await waitFor(() => expect(input).toHaveValue('Oops'));
    expect(screen.queryByRole('link', { name: 'Oops' })).toBeNull();
  });
});

describe('task history restore errors', () => {
  for (const [status, error, text] of [
    [409, 'conflict', /This task changed meanwhile/],
    [422, 'use_complete', /Use Complete for a repeating task/],
  ] as const) {
    it(`${error}: a specific message and the task is fetched again`, async () => {
      taskServer([t1()]);
      let gets = 0;
      server.use(
        http.get(`${API}/api/tasks/:id`, () => {
          gets += 1;
          return HttpResponse.json(t1());
        }),
        http.get(`${API}/api/items/:id/revisions`, () =>
          HttpResponse.json({
            items: [
              {
                version: 2,
                authorIds: [OTHER],
                changedFields: ['dueDate'],
                createdAt: '2026-12-20T10:00:00Z',
                kind: 'edit',
                entityKind: 'task',
              },
              {
                version: 1,
                authorIds: [sampleMe.id],
                changedFields: [],
                createdAt: '2026-12-12T10:00:00Z',
                kind: 'edit',
                entityKind: 'task',
              },
            ],
            nextCursor: null,
          }),
        ),
        http.post(`${API}/api/tasks/:id/revisions/:version/restore`, () =>
          HttpResponse.json(
            error === 'conflict'
              ? { error, current: t1(), conflictingFields: ['dueDate'] }
              : { error },
            { status },
          ),
        ),
      );
      renderAt(`/s/${S}/tasks/${t1().id}`);
      const sheet = await panel();
      await titleBox();
      await userEvent.click(within(sheet).getByRole('button', { name: 'History' }));
      const history = await within(sheet).findByRole('region', { name: 'Task history' });
      const restore = await within(history).findByRole('button', { name: /Restore the version/ });
      const before = gets;
      await userEvent.click(restore);
      expect(await screen.findByText(text)).toBeInTheDocument();
      await waitFor(() => expect(gets).toBeGreaterThan(before));
    });
  }
});

describe('global Add → Task', () => {
  it('an empty panel closed without a title creates nothing', async () => {
    const { calls } = taskServer([t1()]);
    const { router } = renderAt(`/s/${S}/tasks`);
    await screen.findByRole('link', { name: 'Task 1' });
    await act(() => router.navigate(`/s/${S}/tasks/new`, { state: { panel: true } }));
    const title = await titleBox();
    await waitFor(() => expect(title).toHaveFocus());
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull());
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('entering a title creates the task and shows it in the panel', async () => {
    const { calls } = taskServer([]);
    const { router } = renderAt(`/s/${S}/tasks/new`);
    await userEvent.type(await titleBox(), 'Fresh{Enter}');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${taskEntry(901).id}`),
    );
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/api/tasks',
      body: { spaceId: S, title: 'Fresh' },
    });
  });
});

describe('row menu', () => {
  it('Mark as In progress sends the status', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks`);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Task 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark as In progress' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${t1().id}`,
        body: { baseVersion: 1, status: 'in_progress' },
      }),
    );
  });
});

/**
 * PATCH held until the test calls `release()` (then every PATCH answers at once) and refusing a
 * stale `baseVersion` like the API (409): the test decides when a save is in flight.
 */
function strictSlowPatch(store: Map<string, Task>, calls: Call[]) {
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  server.use(
    http.patch(`${API}/api/tasks/:id`, async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
      await released;
      const t = store.get(params.id as string)!;
      if ((body.baseVersion as number) < t.version)
        return HttpResponse.json(
          { error: 'conflict', current: t, conflictingFields: ['x'] },
          { status: 409 },
        );
      const fields = { ...body };
      delete fields.baseVersion;
      delete fields.today;
      const next = { ...t, ...fields, version: t.version + 1 } as Task;
      store.set(t.id, next);
      return HttpResponse.json(next);
    }),
  );
  return { release };
}

describe('review fixes', () => {
  it('description: a second save while the first is in flight uses our new version', async () => {
    const { store, calls } = taskServer([t1()]);
    const { release } = strictSlowPatch(store, calls);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const box = await within(await panel()).findByLabelText('Description');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'First' } });
    await waitFor(() => expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(1));
    // save #1 is in flight: type more and leave the field
    fireEvent.change(box, { target: { value: 'First and second' } });
    fireEvent.blur(box);
    release();
    await waitFor(() => expect(store.get(t1().id)?.description).toBe('First and second'));
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { baseVersion: 1, description: 'First' },
      { baseVersion: 2, description: 'First and second' },
    ]);
    expect(screen.queryByText(/your change was not applied/)).toBeNull();
  });

  it('title: Enter, refocus during the save, Enter again: no conflict; the draft stays shown', async () => {
    const { store, calls } = taskServer([t1()]);
    const { release } = strictSlowPatch(store, calls);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const title = await titleBox();
    await userEvent.clear(title);
    await userEvent.type(title, 'One{Enter}');
    // while the PATCH is in flight the new title is shown, not the old one
    expect(title).toHaveValue('One');
    await userEvent.click(title);
    await userEvent.type(title, ' two{Enter}');
    release();
    await waitFor(() => expect(store.get(t1().id)?.title).toBe('One two'));
    expect(calls.map((c) => c.body)).toEqual([
      { baseVersion: 1, title: 'One' },
      { baseVersion: 2, title: 'One two' },
    ]);
    expect(screen.queryByText(/your change was not applied/)).toBeNull();
  });

  it('description typed just before Esc closes the panel is still saved', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const box = await within(await panel()).findByLabelText('Description');
    await userEvent.click(box);
    await userEvent.type(box, 'Quick note');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull());
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${t1().id}`,
        body: { baseVersion: 1, description: 'Quick note' },
      }),
    );
  });

  it('due date: typing saves on blur only; a partly typed year is refused inline', async () => {
    const { calls } = taskServer([t1()]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const due = await within(await panel()).findByLabelText('Due');
    fireEvent.change(due, { target: { value: '0020-01-05' } });
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    fireEvent.blur(due);
    expect(await within(await panel()).findByRole('alert')).toHaveTextContent(/Not a date/);
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(0);
    fireEvent.change(due, { target: { value: '2030-01-05' } });
    fireEvent.blur(due);
    await waitFor(() =>
      expect(calls.at(-1)?.body).toEqual({ baseVersion: 1, dueDate: '2030-01-05' }),
    );
  });

  it("the task's own space decides the role, not the URL's", async () => {
    const viewer = sampleSpaces[2]!;
    taskServer([t1()], viewer.id);
    server.use(
      http.get(`${API}/api/spaces/${S}/members`, () => HttpResponse.json({ members: [] })),
    );
    renderAt(`/s/${viewer.id}/tasks/${t1().id}`);
    const title = await titleBox();
    expect(title).not.toHaveAttribute('readonly');
  });

  it('a task trashed elsewhere while open shows "in the trash" instead of fields', async () => {
    const { store } = taskServer([t1()]);
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [{ id: t1().id, status: 'trashed', type: 'task', title: 'Task 1', spaceId: S }],
        }),
      ),
    );
    const { qc } = renderAt(`/s/${S}/tasks/${t1().id}`);
    await titleBox();
    store.delete(t1().id);
    await act(() => qc.invalidateQueries({ queryKey: entityKey('task', t1().id) }));
    expect(await screen.findByText('This item is in the trash')).toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).toBeNull();
  });

  it('archived task: the menu offers Unarchive', async () => {
    const archived = { ...t1(), archivedAt: '2026-12-02T10:00:00.000Z', archivedBy: sampleMe.id };
    const { calls, store } = taskServer([archived]);
    server.use(
      http.post(`${API}/api/tasks/:id/unarchive`, ({ request }) => {
        calls.push({ method: 'POST', path: new URL(request.url).pathname, body: null });
        const next = { ...archived, archivedAt: null, archivedBy: null, version: 2 };
        store.set(next.id, next);
        return HttpResponse.json(next);
      }),
    );
    renderAt(`/s/${S}/tasks/${archived.id}`);
    expect(await screen.findByText('This task is archived and read only.')).toBeInTheDocument();
    await userEvent.click(
      within(await panel()).getByRole('button', { name: 'Actions for Task 1' }),
    );
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Unarchive' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/tasks/${archived.id}/unarchive`,
        body: null,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText('This task is archived and read only.')).toBeNull(),
    );
  });

  it('closing the empty panel while the create is in flight does not reopen it', async () => {
    taskServer([t1()]);
    // the create answers only after the panel was closed
    let close!: () => void;
    const closed = new Promise<void>((r) => (close = r));
    server.use(
      http.post(`${API}/api/tasks`, async () => {
        await closed;
        return HttpResponse.json(fullTask(taskEntry(60, { title: 'Late' })), { status: 201 });
      }),
    );
    const { router, qc } = renderAt(`/s/${S}/tasks`);
    await screen.findByRole('link', { name: 'Task 1' });
    await act(() => router.navigate(`/s/${S}/tasks/new`, { state: { panel: true } }));
    await userEvent.type(await titleBox(), 'Late{Enter}');
    await waitFor(() => expect(qc.isMutating()).toBe(1));
    await userEvent.click(screen.getByRole('button', { name: 'Close task' }));
    close();
    // the create has finished and its callbacks ran (an optimistic row named Late exists earlier,
    // so the list is no signal); then a moment in which nothing may reopen the panel
    await waitFor(() => expect(qc.isMutating()).toBe(0));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(router.state.location.pathname).toBe(`/s/${S}/tasks`);
    expect(screen.queryByRole('dialog', { name: 'Task details' })).toBeNull();
  });
});

describe('sheet header (TaskDetail.dc.html)', () => {
  it('shows the breadcrumb: space / home (a task in Tasks)', async () => {
    taskServer([t1()]);
    server.use(
      http.get(`${API}/api/tasks/:id/links`, () =>
        HttpResponse.json({
          home: { type: 'tasks', folderPath: [] },
          projects: [],
          areas: [],
        }),
      ),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const nav = await within(await panel()).findByRole('navigation', { name: 'Task location' });
    await waitFor(() => expect(nav).toHaveTextContent(`${personalSpace.name} / Tasks`));
  });

  it('History lists the revisions and restores an older one', async () => {
    const { calls } = taskServer([t1()]);
    server.use(
      http.get(`${API}/api/items/:id/revisions`, () =>
        HttpResponse.json({
          items: [
            {
              version: 2,
              authorIds: [OTHER],
              changedFields: ['dueDate'],
              createdAt: '2026-12-20T10:00:00Z',
              kind: 'edit',
              entityKind: 'task',
            },
            {
              version: 1,
              authorIds: [sampleMe.id],
              changedFields: [],
              createdAt: '2026-12-12T10:00:00Z',
              kind: 'edit',
              entityKind: 'task',
            },
          ],
          nextCursor: null,
        }),
      ),
      http.post(`${API}/api/tasks/:id/revisions/:version/restore`, async ({ request }) => {
        calls.push({
          method: 'POST',
          path: new URL(request.url).pathname,
          body: await request.json(),
        });
        return HttpResponse.json({ ...t1(), version: 3 });
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const sheet = await panel();
    await titleBox();
    await userEvent.click(within(sheet).getByRole('button', { name: 'History' }));
    const history = await within(sheet).findByRole('region', { name: 'Task history' });
    expect(await within(history).findByText(/Due date changed · Sam Lee/)).toBeVisible();
    expect(within(history).getByText(/Created · Alex Morgan/)).toBeVisible();
    const restore = within(history).getAllByRole('button', { name: /Restore the version/ });
    expect(restore).toHaveLength(1);
    expect(restore[0]).toHaveAccessibleName(/^Restore the version of \S+\s12\sDec(\s2026)?,\s\d/);
    await userEvent.click(restore[0]!);
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/revisions/1/restore'))?.body).toEqual({
        baseVersion: t1().version,
      }),
    );
    expect(await titleBox()).toHaveValue('Task 1');
  });

  it('History lists every kind with one numbering; another kind restores as it, confirmed (P13History)', async () => {
    const { calls } = taskServer([t1()]);
    const cursors: (string | null)[] = [];
    const rev = (version: number, entityKind: string, changedFields: string[], author = OTHER) => ({
      version,
      authorIds: [author],
      changedFields,
      createdAt: `2026-12-1${version}T10:00:00Z`,
      kind: 'edit',
      entityKind,
    });
    server.use(
      http.get(`${API}/api/items/:id/revisions`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        cursors.push(cursor);
        return HttpResponse.json(
          cursor === null
            ? {
                items: [rev(4, 'task', ['kind', 'title']), rev(3, 'event', ['location'])],
                nextCursor: 'c1',
              }
            : {
                items: [rev(2, 'event', ['kind']), rev(1, 'inbox', [], sampleMe.id)],
                nextCursor: null,
              },
        );
      }),
      http.post(`${API}/api/tasks/:id/revisions/:version/restore`, async ({ request }) => {
        calls.push({
          method: 'POST',
          path: new URL(request.url).pathname,
          body: await request.json(),
        });
        return HttpResponse.json({
          ...sampleEvent({ id: t1().id, home: 'inbox' }),
          movedToInbox: true,
        });
      }),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const sheet = await panel();
    await titleBox();
    await userEvent.click(within(sheet).getByRole('button', { name: 'History' }));
    const history = await within(sheet).findByRole('region', { name: 'Task history' });
    expect(await within(history).findByText('Version 4 · Task')).toBeVisible();
    expect(within(history).getByText(/^Type: Event → Task · Sam Lee/)).toBeVisible();
    expect(within(history).getByText('Version 3 · Event')).toBeVisible();
    await userEvent.click(within(history).getByRole('button', { name: 'Load more' }));
    expect(await within(history).findByText('Version 1 · Inbox entry')).toBeVisible();
    expect(within(history).getByText(/^Type: Inbox entry → Event/)).toBeVisible();
    expect(within(history).getByText(/^Captured · Alex Morgan/)).toBeVisible();
    expect(cursors).toEqual([null, 'c1']);
    // a version of another kind: "Restore as event", confirmed, into the Inbox
    await userEvent.click(
      within(history).getByRole('button', { name: 'Restore as event, version 3' }),
    );
    const confirm = await screen.findByRole('dialog', { name: 'Restore as event?' });
    expect(confirm).toHaveTextContent('Restores as event and moves it to the Inbox');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Restore' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path.endsWith('/revisions/3/restore'))?.body).toEqual({
        baseVersion: t1().version,
      }),
    );
    const toast = (await screen.findByText('Restored as event in the Inbox')).closest(
      '[role="status"]',
    ) as HTMLElement;
    expect(toast).toBeVisible();
    expect(within(toast).getByRole('button', { name: 'Open' })).toBeVisible();
  });

  it('History shows 24-hour times (14:05, never 2:05 PM)', async () => {
    taskServer([t1()]);
    server.use(
      http.get(`${API}/api/items/:id/revisions`, () =>
        HttpResponse.json({
          items: [
            {
              version: 1,
              authorIds: [sampleMe.id],
              changedFields: [],
              createdAt: new Date(2026, 11, 3, 14, 5).toISOString(),
              kind: 'edit',
              entityKind: 'task',
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    renderAt(`/s/${S}/tasks/${t1().id}`);
    const sheet = await panel();
    await titleBox();
    await userEvent.click(within(sheet).getByRole('button', { name: 'History' }));
    const history = await within(sheet).findByRole('region', { name: 'Task history' });
    expect(await within(history).findByText(/, 14:05$/)).toBeVisible();
    expect(history).not.toHaveTextContent(/PM|AM/);
  });
});

/** Runs `fn` with the device locale forced to en-US (whose default order is "Dec 3"). */
function inEnUS<T>(fn: () => T): T {
  const Real = Intl.DateTimeFormat;
  const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (
    l?: string | string[],
    o?: Intl.DateTimeFormatOptions,
  ) {
    return new Real(l ?? 'en-US', o);
  } as unknown as typeof Intl.DateTimeFormat);
  try {
    return fn();
  } finally {
    spy.mockRestore();
  }
}

describe('createdLine', () => {
  it('reads "Created <day> by <name> · edited <ago>"', () => {
    const now = new Date(2026, 11, 22, 12, 0);
    const line = inEnUS(() =>
      createdLine(
        {
          createdAt: new Date(2026, 11, 12, 9, 0).toISOString(),
          createdBy: 'u1',
          updatedAt: new Date(2026, 11, 22, 11, 55).toISOString(),
          version: 3,
        },
        () => 'Anna',
        now,
      ),
    );
    expect(line).toBe('Created 12\u00a0Dec by Anna · edited 5\u00a0min ago');
    expect(
      createdLine(
        { createdAt: now.toISOString(), createdBy: null, updatedAt: now.toISOString(), version: 1 },
        () => 'x',
        now,
      ),
    ).not.toMatch(/edited|by/);
  });
});

describe('last done (routines)', () => {
  const routine = (over: Partial<Task> = {}) =>
    fullTask(taskEntry(1, { repeatRule: 'FREQ=DAILY', repeatMode: 'by_schedule' }), {
      dueDate: '2030-01-02',
      version: 5,
      ...over,
    });
  const done = (over: Partial<TaskLogEntry> = {}): TaskLogEntry => ({
    id: uuid(7001),
    spaceId: S,
    taskId: routine().id,
    kind: 'completion',
    userId: sampleMe.id,
    occurredAt: new Date().toISOString(),
    source: null,
    startedAt: null,
    endedAt: null,
    durationSeconds: null,
    eventId: null,
    completionId: null,
    fromStatus: null,
    toStatus: null,
    dueDate: '2030-01-01',
    nextDueDate: null,
    taskVersion: 5,
    voidedAt: null,
    voidedBy: null,
    note: '',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...over,
  });
  const line = async () => within(await panel()).findByTestId('last-done');

  it('lastDoneWhen: today, yesterday, else the date', () => {
    const now = new Date(2030, 0, 10, 12, 0);
    expect(lastDoneWhen(new Date(2030, 0, 10, 8, 5).toISOString(), now)).toBe('today, 08:05');
    expect(lastDoneWhen(new Date(2030, 0, 9, 23, 0).toISOString(), now)).toBe('yesterday, 23:00');
    expect(lastDoneWhen(new Date(2030, 0, 3, 7, 30).toISOString(), now)).toMatch(/3.*07:30$/);
  });

  it('shows "Last done … by you" with Undo; Undo restores the task at once', async () => {
    const { calls, store } = taskServer([routine()], S, [done()]);
    const restored = routine({ dueDate: '2030-01-01', version: 6 });
    server.use(
      http.post(`${API}/api/task-log/:cid/undo`, async ({ request, params }) => {
        calls.push({
          method: 'POST',
          path: new URL(request.url).pathname,
          body: await request.json(),
        });
        expect(params.cid).toBe(uuid(7001));
        store.set(restored.id, restored);
        return HttpResponse.json({
          task: restored,
          entry: done({ voidedAt: new Date().toISOString(), voidedBy: sampleMe.id }),
        });
      }),
    );
    renderAt(`/s/${S}/tasks/${routine().id}`);
    expect(await line()).toHaveTextContent(/^Last done today, \d\d:\d\d by you/);
    await userEvent.click(within(await line()).getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/task-log/${uuid(7001)}/undo`,
        body: { baseVersion: 5 },
      }),
    );
    expect(await screen.findByText('Completion undone')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('due-text')).toHaveTextContent(/1 Jan/));
  });

  it('another member and a changed task: no Undo, the hint instead', async () => {
    taskServer([routine({ version: 7 })], S, [done({ userId: OTHER })]);
    renderAt(`/s/${S}/tasks/${routine().id}`);
    const l = await line();
    expect(l).toHaveTextContent('by Sam Lee');
    expect(l).toHaveTextContent('Changed since; use History');
    expect(within(l).queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('no completion yet: no line', async () => {
    taskServer([routine()], S, []);
    renderAt(`/s/${S}/tasks/${routine().id}`);
    await titleBox();
    await waitFor(() => expect(screen.queryByTestId('last-done')).toBeNull());
  });

  it('viewer: the line without Undo', async () => {
    const viewer = sampleSpaces[2]!;
    taskServer([{ ...routine(), spaceId: viewer.id }], viewer.id, [done()]);
    renderAt(`/s/${viewer.id}/tasks/${routine().id}`);
    const l = await line();
    expect(l).toHaveTextContent(/^Last done today/);
    expect(within(l).queryByRole('button')).toBeNull();
  });
});

describe('change type of a filed task (P13ChangeType, P13Moved)', () => {
  /** The type change and its Undo behind MSW; the Inbox list answers the item in its new kind. */
  function kindServer() {
    const writes: Call[] = [];
    let kind: 'task' | 'event' = 'task';
    const asEvent = () => ({
      ...eventItem(1, { id: t1().id, title: 'Task 1', home: 'inbox', version: 2 }),
      links: [],
    });
    server.use(
      http.post(`${API}/api/items/:id/kind`, async ({ request }) => {
        const body = (await request.json()) as { kind: 'task' | 'event' };
        writes.push({ method: 'POST', path: new URL(request.url).pathname, body });
        kind = body.kind;
        const item =
          kind === 'event'
            ? sampleEvent({ id: t1().id, title: 'Task 1', home: 'inbox', version: 2 })
            : { ...t1(), home: 'inbox', version: 3 };
        return HttpResponse.json({ item, previousKind: 'task', carried: [], warnings: [] });
      }),
      http.post(`${API}/api/items/:id/send`, async ({ request }) => {
        writes.push({
          method: 'POST',
          path: new URL(request.url).pathname,
          body: await request.json(),
        });
        return HttpResponse.json({ ...t1(), version: 4 });
      }),
      http.get(`${API}/api/spaces/${S}/inbox`, () =>
        HttpResponse.json({ items: kind === 'event' ? [asEvent()] : [], nextCursor: null }),
      ),
      http.get(`${API}/api/events/:id`, () =>
        HttpResponse.json(sampleEvent({ id: t1().id, title: 'Task 1', home: 'inbox', version: 2 })),
      ),
      http.get(`${API}/api/events/:id/links`, () =>
        HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
      ),
    );
    return writes;
  }

  const openChangeType = async () => {
    await userEvent.click(within(await panel()).getByRole('button', { name: /Actions for/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Change type/ }));
    return screen.findByRole('menu', { name: 'Change type' });
  };

  it('the ⋯ menu: Change type › with the warning and the other kinds; Create project / area', async () => {
    taskServer([{ ...t1(), dueDate: '2030-01-08' }]);
    kindServer();
    renderAt(`/s/${S}/tasks/${t1().id}`);
    await titleBox();
    await userEvent.click(within(await panel()).getByRole('button', { name: /Actions for/ }));
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items).toEqual(
      expect.arrayContaining([
        'Change type',
        'Create project from this…',
        'Create area from this…',
      ]),
    );
    await userEvent.click(screen.getByRole('menuitem', { name: /Change type/ }));
    const sub = await screen.findByRole('menu', { name: 'Change type' });
    expect(sub).toHaveTextContent('It will move back to the Inbox');
    expect(
      within(sub)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual(['Event · all-day Tue\u00a08\u00a0Jan\u00a02030', 'Document', 'Inbox entry']);
  });

  it('hidden for an archived task (CC-05 c5)', async () => {
    taskServer([{ ...t1(), archivedAt: '2026-12-02T10:00:00.000Z', archivedBy: sampleMe.id }]);
    renderAt(`/s/${S}/tasks/${t1().id}`);
    await titleBox();
    await userEvent.click(within(await panel()).getByRole('button', { name: /Actions for/ }));
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items).not.toContain('Change type');
    expect(items).not.toContain('Create project from this…');
  });

  it('hidden for a viewer', async () => {
    const viewer = sampleSpaces[2]!;
    taskServer([{ ...t1(), spaceId: viewer.id }], viewer.id);
    renderAt(`/s/${viewer.id}/tasks/${t1().id}`);
    await titleBox();
    await userEvent.click(within(await panel()).getByRole('button', { name: /Actions for/ }));
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items).not.toContain('Change type');
    expect(items).not.toContain('Create project from this…');
  });

  it('to an event: the panel switches in place, the toast has Undo (only the kind back) and Open', async () => {
    taskServer([t1()]);
    const writes = kindServer();
    const { router } = renderAt(`/s/${S}/tasks/${t1().id}`);
    await titleBox();
    await userEvent.click(within(await openChangeType()).getByRole('menuitem', { name: /^Event/ }));
    await waitFor(() =>
      expect(writes[0]).toEqual({
        method: 'POST',
        path: `/api/items/${t1().id}/kind`,
        body: { kind: 'event', baseVersion: t1().version, today: todayLocal() },
      }),
    );
    // same URL, the item's Inbox panel in its new kind (CC-05 c3)
    expect(await screen.findByRole('tab', { name: 'Event', selected: true })).toBeVisible();
    expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${t1().id}`);
    const toast = (
      await screen.findByText('“Task 1” is an event now and moved to the Inbox')
    ).closest('[role="status"]') as HTMLElement;
    expect(toast).toBeVisible();
    expect(within(toast).getByRole('button', { name: 'Open' })).toBeVisible();
    await userEvent.click(within(toast).getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(writes.slice(1)).toEqual([
        {
          method: 'POST',
          path: `/api/items/${t1().id}/kind`,
          body: { kind: 'task', baseVersion: 2, today: todayLocal() },
        },
      ]),
    );
    // back to the task panel; it stays in the Inbox (CC-05 c2: no send)
    expect(await titleBox()).toHaveValue('Task 1');
    expect(writes.some((w) => w.path.endsWith('/send'))).toBe(false);
  });

  it('Open of the toast goes to the item in the Inbox', async () => {
    taskServer([t1()]);
    kindServer();
    const { router } = renderAt(`/s/${S}/tasks/${t1().id}`);
    // the shell registers the router for the toasts' Open (they render outside it)
    setToastNavigator((to) => void router.navigate(to));
    await titleBox();
    await userEvent.click(within(await openChangeType()).getByRole('menuitem', { name: /^Event/ }));
    const toast = (
      await screen.findByText('“Task 1” is an event now and moved to the Inbox')
    ).closest('[role="status"]') as HTMLElement;
    await userEvent.click(await within(toast).findByRole('button', { name: 'Open' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/inbox/items/${t1().id}`),
    );
  });
});

describe('overdue reschedule (2026-12-30)', () => {
  const today = todayLocal();
  const yesterday = addDays(today, -1);
  const late = (over: Partial<Task> = {}) =>
    fullTask(taskEntry(1), { dueDate: yesterday, ...over });
  const patches = (calls: Call[]) => calls.filter((c) => c.method === 'PATCH');

  it('the panel\'s "overdue" is a button: Tomorrow saves at once; Undo restores the date', async () => {
    const { calls } = taskServer([late()]);
    renderAt(`/s/${S}/tasks/${late().id}`);
    const p = await panel();
    const button = await within(p).findByRole('button', {
      name: plain(`Overdue since ${formatWeekdayDate(yesterday)}, reschedule`),
    });
    expect(button).toHaveTextContent('overdue');
    await userEvent.click(button);
    const quick = await within(p).findByRole('group', { name: 'Quick choices' });
    expect(
      within(quick)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual([
      expect.stringMatching(/^Today/),
      expect.stringMatching(/^Tomorrow/),
      expect.stringMatching(/^Next week/),
    ]);
    expect(within(p).getByRole('button', { name: 'No date' })).toBeVisible();
    await userEvent.click(within(quick).getByRole('button', { name: /^Tomorrow/ }));
    await waitFor(() =>
      expect(patches(calls).at(-1)?.body).toEqual({ baseVersion: 1, dueDate: addDays(today, 1) }),
    );
    expect(await screen.findByText('Moved to Tomorrow')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(patches(calls).at(-1)?.body).toEqual({ baseVersion: 2, dueDate: yesterday }),
    );
    expect(patches(calls)).toHaveLength(2);
  });

  it('Undo sends the version the move produced: a later change conflicts instead of being overwritten', async () => {
    const { calls } = taskServer([late()]);
    renderAt(`/s/${S}/tasks/${late().id}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: /^Overdue since/ }));
    await userEvent.click(await within(p).findByRole('button', { name: /^Tomorrow/ }));
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    // another change after the move (version 3)
    await userEvent.click(within(p).getByRole('button', { name: 'In progress' }));
    await waitFor(() => expect(patches(calls)).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(patches(calls).at(-1)?.body).toEqual({ baseVersion: 2, dueDate: yesterday }),
    );
  });

  it('a routine moves the same way: only its due date is sent (rule and start untouched)', async () => {
    const routine = late({
      repeatRule: 'FREQ=WEEKLY',
      repeatStart: addDays(today, -8),
      repeatMode: 'by_schedule',
    });
    const { calls, store } = taskServer([routine]);
    renderAt(`/s/${S}/tasks/${routine.id}`);
    const p = await panel();
    await userEvent.click(await within(p).findByRole('button', { name: /^Overdue since/ }));
    await userEvent.click(await within(p).findByRole('button', { name: /^Next week/ }));
    const next = quickDueDates(today, 'monday')[2]!.date;
    await waitFor(() =>
      expect(patches(calls).at(-1)?.body).toEqual({ baseVersion: 1, dueDate: next }),
    );
    expect(store.get(routine.id)).toMatchObject({
      repeatRule: 'FREQ=WEEKLY',
      repeatStart: addDays(today, -8),
    });
  });

  it('No date clears it ("Due date removed"); a typed date saves without a toast', async () => {
    const { calls } = taskServer([late()]);
    renderAt(`/s/${S}/tasks/${late().id}`);
    const p = await panel();
    const due = await within(p).findByLabelText('Due');
    fireEvent.change(due, { target: { value: addDays(today, -2) } });
    fireEvent.blur(due);
    await waitFor(() => expect(patches(calls)).toHaveLength(1));
    expect(screen.queryByText(/^Moved to/)).toBeNull();
    await userEvent.click(await within(p).findByRole('button', { name: /^Overdue since/ }));
    await userEvent.click(await within(p).findByRole('button', { name: 'No date' }));
    await waitFor(() =>
      expect(patches(calls).at(-1)?.body).toEqual({ baseVersion: 2, dueDate: null }),
    );
    expect(await screen.findByText('Due date removed')).toBeVisible();
  });

  it('a Tasks row: the overdue date is a button with the quick choices; Today saves it', async () => {
    const { calls } = taskServer([late({ version: 3 })]);
    renderAt(`/s/${S}/tasks`);
    const button = await screen.findByRole('button', {
      name: plain(`Overdue since ${formatWeekdayDate(yesterday)}, reschedule`),
    });
    expect(button).toHaveTextContent(/^Overdue$/);
    expect(button.parentElement).toHaveTextContent(/^Overdue · /);
    await userEvent.click(button);
    const pop = await screen.findByRole('dialog', { name: 'Reschedule' });
    await userEvent.click(within(pop).getByRole('button', { name: /^Today/ }));
    await waitFor(() =>
      expect(patches(calls).at(-1)?.body).toEqual({ baseVersion: 3, dueDate: today }),
    );
    expect(await screen.findByText('Moved to Today')).toBeVisible();
  });
});
