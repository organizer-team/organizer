import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { generateKeyBetween } from 'fractional-indexing';
import { delay, http, HttpResponse } from 'msw';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMatchMedia } from '../test-media.ts';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import {
  area,
  fullTask,
  plainArea,
  plainProject,
  project,
  taskEntry,
  uuid,
} from '../test/para-fixtures.ts';
import { AreaPage, InboxEntryItems, ProjectPage } from './ContainerPage.tsx';
import { listboxOf } from '../test/select.ts';

const linked = (n: number, type: 'task' | 'document' | 'event' | 'inbox', position: string) => ({
  linkId: uuid(7000 + n),
  position,
  id: uuid(3000 + n),
  title: `${type} ${n}`,
  type,
});

function renderAt(path: string) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      { path: '/s/:spaceId/projects/:id', element: <ProjectPage /> },
      { path: '/s/:spaceId/areas/:id', element: <AreaPage /> },
      { path: '/s/:spaceId/documents/:id', element: <p>document page</p> },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

function projectApi(spaceId = personalSpace.id) {
  const p = plainProject(
    project(1, { spaceId, description: 'Plan it', deadline: '2030-06-01', version: 3 }),
  );
  const calls: { method: string; path: string; body: unknown }[] = [];
  const record = async (request: Request) => {
    calls.push({
      method: request.method,
      path: new URL(request.url).pathname,
      body: request.method === 'GET' ? null : await request.json().catch(() => null),
    });
  };
  server.use(
    http.get(`${API}/api/projects/${p.id}`, () => HttpResponse.json(p)),
    http.get(`${API}/api/projects/${p.id}/links`, () =>
      HttpResponse.json({
        areas: [
          { linkId: uuid(7100), position: 'a0', id: area(1).id, title: 'Health', type: 'area' },
        ],
        items: [
          linked(1, 'task', 'a1'),
          linked(2, 'document', 'a2'),
          linked(3, 'task', 'a3'),
          linked(4, 'event', 'a4'),
          linked(5, 'task', 'a5'),
        ],
        hiddenArchivedCount: 0,
      }),
    ),
    http.post(`${API}/api/tasks`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({}, { status: 201 });
    }),
    http.patch(`${API}/api/links/:id`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({
        id: uuid(7001),
        spaceId,
        from: { type: 'project', id: p.id },
        to: { type: 'task', id: uuid(3001) },
        position: 'a4',
      });
    }),
    http.post(`${API}/api/projects/${p.id}/complete`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ ...p, status: 'completed', completedAt: p.updatedAt, version: 4 });
    }),
  );
  return { p, calls };
}

describe('Project page', () => {
  it('shows breadcrumb, badges, area chips and the three sections', async () => {
    const { p } = projectApi();
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Project 1' })).toBeInTheDocument();
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Projects' })).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText('Plan it')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Area · Health' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Tasks · 3' })).toBeInTheDocument();
    const tasks = screen.getByRole('region', { name: 'Tasks' });
    expect(
      within(tasks)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['task 1', 'task 3', 'task 5']);
    expect(
      within(screen.getByRole('region', { name: 'Documents' })).getByText('document 2'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Events' })).getByText('event 4'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Items created on this page are stored in Resources and linked to Project 1.',
      ),
    ).toBeInTheDocument();
  });

  it('two columns: tasks on the left, documents and events stacked on the right', async () => {
    const { p } = projectApi();
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const tasks = await screen.findByRole('region', { name: 'Tasks' });
    const docs = screen.getByRole('region', { name: 'Documents' });
    const events = screen.getByRole('region', { name: 'Events' });
    expect(docs.parentElement).toBe(events.parentElement);
    expect(docs.parentElement).not.toBe(tasks.parentElement);
    expect(docs.parentElement?.parentElement).toBe(tasks.parentElement);
    expect(tasks.parentElement?.className).toContain('xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]');
    expect(tasks.parentElement?.className).not.toContain('lg:grid-cols');
  });

  it('quick add: POST /api/tasks with linkTo the project', async () => {
    const { p, calls } = projectApi();
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const tasks = await screen.findByRole('region', { name: 'Tasks' });
    await userEvent.type(within(tasks).getByLabelText('Add task'), 'Buy tickets{Enter}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/tasks',
        body: {
          spaceId: personalSpace.id,
          title: 'Buy tickets',
          linkTo: [{ type: 'project', id: p.id }],
        },
      }),
    );
  });

  it('documents: a row opens the document page; "+ Add document" creates it linked and opens it', async () => {
    const { p } = projectApi();
    const created: unknown[] = [];
    server.use(
      http.post(`${API}/api/documents`, async ({ request }) => {
        created.push(await request.json());
        return HttpResponse.json(
          {
            id: uuid(3999),
            spaceId: personalSpace.id,
            version: 1,
            createdAt: p.createdAt,
            updatedAt: p.createdAt,
            createdBy: null,
            updatedBy: null,
            archivedAt: null,
            archivedBy: null,
            home: 'resources',
            folderId: null,
            title: '',
            description: '',
            position: 'a0',
          },
          { status: 201 },
        );
      }),
    );
    const router = renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const docs = await screen.findByRole('region', { name: 'Documents' });
    expect(within(docs).getByRole('link', { name: 'document 2' })).toHaveAttribute(
      'href',
      `/s/${personalSpace.id}/documents/${uuid(3002)}`,
    );
    await userEvent.click(within(docs).getByRole('button', { name: 'New document' }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${personalSpace.id}/documents/${uuid(3999)}`),
    );
    expect(created).toEqual([
      { spaceId: personalSpace.id, title: '', linkTo: [{ type: 'project', id: p.id }] },
    ]);
    expect(router.state.location.state).toEqual({
      from: { path: `/s/${personalSpace.id}/projects/${p.id}`, label: 'Project 1' },
      focusTitle: true,
    });
  });

  it('quick add: a failure keeps the text, a success clears it', async () => {
    const { p } = projectApi();
    let fail = true;
    server.use(
      http.post(`${API}/api/tasks`, () =>
        fail
          ? HttpResponse.json({ error: 'internal_error' }, { status: 500 })
          : HttpResponse.json(fullTask(taskEntry(1)), { status: 201 }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const tasks = await screen.findByRole('region', { name: 'Tasks' });
    const input = within(tasks).getByLabelText('Add task');
    await userEvent.type(input, 'Buy tickets{Enter}');
    expect(await screen.findByText('Couldn’t update. Try again')).toBeInTheDocument();
    expect(input).toHaveValue('Buy tickets');
    fail = false;
    await userEvent.type(input, '{Enter}');
    await waitFor(() => expect(input).toHaveValue(''));
  });

  it('linked tasks reorder by keyboard: PATCH /api/links/:id with a position between neighbours', async () => {
    const { p, calls } = projectApi();
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const handle = await screen.findByRole('button', { name: 'Reorder task 1' });
    handle.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/links/${uuid(7001)}`,
        body: { position: generateKeyBetween('a3', 'a5') },
      }),
    );
  });

  it('linked task checkbox: reads the task, then PATCH done at once (optimistic)', async () => {
    const { p, calls } = projectApi();
    const task = fullTask(taskEntry(1, { title: 'task 1' }), { version: 4 });
    let answered = false;
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: answered ? 'done' : 'todo', version: 4 }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/tasks/${task.id}`, () => HttpResponse.json(task)),
      http.patch(`${API}/api/tasks/${task.id}`, async ({ request }) => {
        calls.push({ method: 'PATCH', path: `/api/tasks/${task.id}`, body: await request.json() });
        answered = true;
        return HttpResponse.json({ ...task, status: 'done', done: true, version: 5 });
      }),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const box = await screen.findByRole('checkbox', { name: 'Done: task 1' });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    await waitFor(() => expect(box).toBeChecked());
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${task.id}`,
        body: { baseVersion: 4, status: 'done' },
      }),
    );
    expect(await screen.findByText('Task completed')).toBeInTheDocument();
  });

  it('linked task checkbox ticks instantly while the task is still being read', async () => {
    const { p, calls } = projectApi();
    const task = fullTask(taskEntry(1, { title: 'task 1' }), { version: 4 });
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo', version: 4 }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/tasks/${task.id}`, async () => {
        await delay('infinite');
        return HttpResponse.json(task);
      }),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const box = await screen.findByRole('checkbox', { name: 'Done: task 1' });
    await userEvent.click(box);
    // checked before the task has been read (no PATCH yet)
    await waitFor(() => expect(box).toBeChecked());
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([]);
  });

  it('linked task without a version: not ticked until the task is read, then PATCH with its version', async () => {
    const { p, calls } = projectApi();
    const task = fullTask(taskEntry(1, { title: 'task 1' }), { version: 6 });
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo' }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/tasks/${task.id}`, async () => {
        await gate;
        return HttpResponse.json(task);
      }),
      http.patch(`${API}/api/tasks/${task.id}`, async ({ request }) => {
        calls.push({ method: 'PATCH', path: `/api/tasks/${task.id}`, body: await request.json() });
        return HttpResponse.json({ ...task, status: 'done', done: true, version: 7 });
      }),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const box = await screen.findByRole('checkbox', { name: 'Done: task 1' });
    await userEvent.click(box);
    await new Promise((r) => setTimeout(r, 30));
    expect(box).not.toBeChecked();
    release();
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
        baseVersion: 6,
        status: 'done',
      }),
    );
  });

  it('linked task checkbox rolls back when reading the task fails', async () => {
    const { p } = projectApi();
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo', version: 4 }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/tasks/${uuid(3001)}`, () =>
        HttpResponse.json({ error: 'internal_error' }, { status: 500 }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const box = await screen.findByRole('checkbox', { name: 'Done: task 1' });
    await userEvent.click(box);
    expect(await screen.findByText('Couldn’t update. Try again')).toBeInTheDocument();
    await waitFor(() => expect(box).not.toBeChecked());
  });

  it('linked "Ask me" routine: ticks, asks the date; Cancel rolls back', async () => {
    const { p, calls } = projectApi();
    const task = fullTask(taskEntry(1, { title: 'task 1' }), {
      version: 4,
      repeatRule: 'FREQ=WEEKLY',
      repeatMode: 'ask',
      dueDate: '2030-01-18',
    });
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo', version: 4 }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/tasks/${task.id}`, () => HttpResponse.json(task)),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const box = await screen.findByRole('checkbox', { name: 'Done: task 1' });
    await userEvent.click(box);
    const dialog = await screen.findByRole('dialog', { name: 'Next due date' });
    expect(box).toBeChecked();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(box).not.toBeChecked());
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
  });

  it('linked task: "Remove from project" unlinks at once; Undo links it again', async () => {
    const { p, calls } = projectApi();
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo', version: 1 }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.delete(`${API}/api/links/:id`, ({ params }) => {
        calls.push({ method: 'DELETE', path: `/api/links/${params.id as string}`, body: null });
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API}/api/links`, async ({ request }) => {
        calls.push({ method: 'POST', path: '/api/links', body: await request.json() });
        return HttpResponse.json(
          {
            id: uuid(7002),
            spaceId: personalSpace.id,
            from: { type: 'project', id: p.id },
            to: { type: 'task', id: uuid(3001) },
            position: 'a1',
          },
          { status: 201 },
        );
      }),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for task 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Remove from project' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'DELETE',
        path: `/api/links/${uuid(7001)}`,
        body: null,
      }),
    );
    const toast = await screen.findByText('Removed from project');
    await userEvent.click(within(toast.parentElement!).getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/links',
        body: {
          from: { type: 'project', id: p.id },
          to: { type: 'task', id: uuid(3001) },
          position: 'a1',
        },
      }),
    );
  });

  it('linked task row ⋯: Change type › and Create project / area first, Remove last (PR 13)', async () => {
    const { p } = projectApi();
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo', version: 1, home: 'tasks' }],
          hiddenArchivedCount: 0,
        }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for task 1' }));
    const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
    expect(items.slice(0, 3)).toEqual([
      'Change type',
      'Create project from this…',
      'Create area from this…',
    ]);
    expect(items.at(-1)).toBe('Remove from project');
  });

  it('linked task: Mark as In progress from the row menu', async () => {
    const { p, calls } = projectApi();
    const task = fullTask(taskEntry(1, { title: 'task 1' }));
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [{ ...linked(1, 'task', 'a1'), status: 'todo', version: 1 }],
          hiddenArchivedCount: 0,
        }),
      ),
      http.patch(`${API}/api/tasks/${task.id}`, async ({ request }) => {
        calls.push({ method: 'PATCH', path: `/api/tasks/${task.id}`, body: await request.json() });
        return HttpResponse.json({ ...task, status: 'in_progress', version: 2 });
      }),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for task 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Mark as In progress' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'PATCH',
        path: `/api/tasks/${task.id}`,
        body: { baseVersion: 1, status: 'in_progress' },
      }),
    );
  });

  it('Complete sends the base version', async () => {
    const { p, calls } = projectApi();
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Complete' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/projects/${p.id}/complete`,
        body: { baseVersion: 3 },
      }),
    );
  });

  it('viewer: no actions, quick add or drag handles', async () => {
    const viewer = sampleSpaces[2]!;
    const { p } = projectApi(viewer.id);
    renderAt(`/s/${viewer.id}/projects/${p.id}`);
    await screen.findByRole('heading', { level: 1, name: 'Project 1' });
    await screen.findByText('task 1');
    expect(screen.queryByRole('button', { name: 'Complete' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    expect(screen.queryByLabelText('Add task')).toBeNull();
    expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link existing area' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link existing task' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Unlink / })).toBeNull();
    // the title is a plain heading, no field
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
  });
});

describe('Project title, edited in place', () => {
  function titleApi(reply: (body: Record<string, unknown>) => Response | Promise<Response>) {
    const { p } = projectApi();
    const patches: Record<string, unknown>[] = [];
    let current: Record<string, unknown> = p;
    server.use(
      http.get(`${API}/api/projects/${p.id}`, () => HttpResponse.json(current)),
      http.patch(`${API}/api/projects/${p.id}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        patches.push(body);
        const res = await reply(body);
        const json = (await res.clone().json()) as Record<string, unknown>;
        // the server's state after the reply: the saved object, or the conflict's `current`
        if (res.ok) current = json;
        else if (res.status === 409) current = json.current as Record<string, unknown>;
        return res;
      }),
    );
    return { p, patches };
  }
  const ok = (p: ReturnType<typeof plainProject>) => (body: Record<string, unknown>) =>
    HttpResponse.json({ ...p, title: body.title, version: p.version + 1 });

  async function field(p: { id: string }) {
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    return screen.findByRole('textbox', { name: 'Title' });
  }

  it('saves on blur with the base version', async () => {
    const holder: { p?: ReturnType<typeof plainProject> } = {};
    const { p, patches } = titleApi((b) => ok(holder.p!)(b));
    holder.p = p;
    const title = await field(p);
    expect(title).toHaveValue('Project 1');
    await userEvent.clear(title);
    await userEvent.type(title, 'Garden');
    await userEvent.tab();
    await waitFor(() => expect(patches).toEqual([{ baseVersion: 3, title: 'Garden' }]));
    expect(await screen.findByRole('heading', { level: 1, name: 'Garden' })).toBeInTheDocument();
  });

  it('saves on Enter', async () => {
    const holder: { p?: ReturnType<typeof plainProject> } = {};
    const { p, patches } = titleApi((b) => ok(holder.p!)(b));
    holder.p = p;
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.type(title, 'Shed{Enter}');
    await waitFor(() => expect(patches).toEqual([{ baseVersion: 3, title: 'Shed' }]));
  });

  it('Esc reverts without saving', async () => {
    const { p, patches } = titleApi(() => HttpResponse.json({}, { status: 500 }));
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.type(title, 'Nope{Escape}');
    expect(title).toHaveValue('Project 1');
    expect(patches).toEqual([]);
  });

  it('409: the typed title stays with "Not saved", Use theirs shows the current one', async () => {
    const holder: { p?: ReturnType<typeof plainProject> } = {};
    const { p } = titleApi(() =>
      HttpResponse.json(
        {
          error: 'conflict',
          current: { ...holder.p!, title: 'Their title', version: 4 },
          conflictingFields: ['title'],
        },
        { status: 409 },
      ),
    );
    holder.p = p;
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine{Enter}');
    expect(await screen.findByText(/your change was not applied/)).toBeInTheDocument();
    expect(title).toHaveValue('Mine');
    await userEvent.click(await screen.findByRole('button', { name: 'Use theirs for the title' }));
    expect(title).toHaveValue('Their title');
  });

  it('two saves back to back: the second waits and carries the version of the first', async () => {
    const holder: { p?: ReturnType<typeof plainProject>; v: number } = { v: 3 };
    const { p, patches } = titleApi(async (b) => {
      await delay(patches.length === 1 ? 150 : 0);
      holder.v += 1;
      return HttpResponse.json({ ...holder.p!, title: b.title, version: holder.v });
    });
    holder.p = p;
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.type(title, 'First{Enter}');
    // the first reply is still on its way
    await userEvent.clear(title);
    await userEvent.type(title, 'Second{Enter}');
    await waitFor(() =>
      expect(patches).toEqual([
        { baseVersion: 3, title: 'First' },
        { baseVersion: 4, title: 'Second' },
      ]),
    );
    expect(screen.queryByText(/your change was not applied/)).toBeNull();
  });

  it('an empty title is refused: an error, no PATCH, the old title back', async () => {
    const { p, patches } = titleApi(() => HttpResponse.json({}, { status: 500 }));
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent('A title is required');
    expect(patches).toEqual([]);
    expect(title).toHaveValue('Project 1');
  });

  it('Enter then blur sends exactly one PATCH', async () => {
    const holder: { p?: ReturnType<typeof plainProject> } = {};
    const { p, patches } = titleApi((b) => ok(holder.p!)(b));
    holder.p = p;
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.type(title, 'Once{Enter}');
    await userEvent.tab();
    await waitFor(() => expect(patches).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(patches).toHaveLength(1);
  });

  it('Retry after a 409 saves over the current version (4)', async () => {
    const holder: { p?: ReturnType<typeof plainProject> } = {};
    let conflict = true;
    const { p, patches } = titleApi((b) => {
      if (conflict) {
        conflict = false;
        return HttpResponse.json(
          {
            error: 'conflict',
            current: { ...holder.p!, title: 'Their title', version: 4 },
            conflictingFields: ['title'],
          },
          { status: 409 },
        );
      }
      return HttpResponse.json({ ...holder.p!, title: b.title, version: 5 });
    });
    holder.p = p;
    const title = await field(p);
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine{Enter}');
    await userEvent.click(await screen.findByRole('button', { name: 'Retry saving the title' }));
    await waitFor(() => expect(patches.at(-1)).toEqual({ baseVersion: 4, title: 'Mine' }));
  });

  it('archived: a plain heading, no field', async () => {
    const p = plainProject(
      project(1, { spaceId: personalSpace.id, archivedAt: '2030-01-01T00:00:00.000Z' }),
    );
    projectApi();
    server.use(http.get(`${API}/api/projects/${p.id}`, () => HttpResponse.json(p)));
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'Project 1' })).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
  });

  it('the details dialog edits description and deadline, not the title', async () => {
    const { p } = projectApi();
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Project 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit details' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project details' });
    expect(within(dialog).queryByLabelText('Title')).toBeNull();
    expect(within(dialog).getByLabelText('Description')).toHaveValue('Plan it');
  });
});

describe('Area page', () => {
  it('shows the ongoing badge, linked projects and links a project', async () => {
    const a = plainArea(area(1, { description: 'Body and mind' }));
    let linkBody: unknown = null;
    server.use(
      http.get(`${API}/api/areas/${a.id}`, () => HttpResponse.json(a)),
      http.get(`${API}/api/areas/${a.id}/links`, () =>
        HttpResponse.json({
          projects: [
            {
              linkId: uuid(7200),
              position: 'a0',
              id: project(1).id,
              title: 'Run',
              type: 'project',
              status: 'active',
            },
          ],
          items: [],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/projects`, () =>
        HttpResponse.json({
          items: [project(1, { title: 'Run' }), project(2, { title: 'Swim' })],
          nextCursor: null,
        }),
      ),
      http.post(`${API}/api/links`, async ({ request }) => {
        linkBody = await request.json();
        return HttpResponse.json(
          {
            id: uuid(7300),
            spaceId: personalSpace.id,
            from: { type: 'project', id: project(2).id },
            to: { type: 'area', id: a.id },
            position: 'a1',
          },
          { status: 201 },
        );
      }),
    );
    renderAt(`/s/${personalSpace.id}/areas/${a.id}`);
    expect(await screen.findByText('Area · ongoing')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: 'Run' })).toBeInTheDocument();
    expect(screen.getByText(/stored in Resources and linked to Area 1\./)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /^Tasks · \d+ open$/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Link existing project' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link project' });
    const select = await within(dialog).findByLabelText('Project');
    expect(
      within(listboxOf(select))
        .getAllByRole('option', { hidden: true })
        .map((o) => o.textContent),
    ).toEqual(['Swim']);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link' }));
    await waitFor(() =>
      expect(linkBody).toEqual({
        from: { type: 'project', id: project(2).id },
        to: { type: 'area', id: a.id },
      }),
    );
  });
});

describe('Project and area that cannot be shown', () => {
  const S = personalSpace.id;
  const ID = uuid(1999);
  const notFound = (kind: string, status: string, spaceId = S) =>
    server.use(
      http.get(`${API}/api/${kind}/${ID}`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
      http.get(`${API}/api/${kind}/${ID}/links`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [
            status === 'trashed'
              ? { id: ID, status, type: 'project', title: 'Old', spaceId }
              : { id: ID, status },
          ],
        }),
      ),
    );

  it('a project 404 that no longer exists: its screen, a way back, no Retry', async () => {
    notFound('projects', 'purged');
    renderAt(`/s/${S}/projects/${ID}`);
    expect(await screen.findByText('This project no longer exists')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to Projects' })).toHaveAttribute(
      'href',
      `/s/${S}/projects`,
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a project in the trash: "Open in trash" for an editor', async () => {
    notFound('projects', 'trashed');
    renderAt(`/s/${S}/projects/${ID}`);
    expect(await screen.findByText('This project is in the trash')).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Open in trash' })).toHaveAttribute(
      'href',
      `/s/${S}/trash`,
    );
  });

  it('an area without access', async () => {
    notFound('areas', 'no_access');
    renderAt(`/s/${S}/areas/${ID}`);
    expect(await screen.findByText('You don’t have access to this area')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to Areas' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'Open in trash' })).toBeNull();
  });

  it('the check fails: "Couldn’t check this project" with Retry', async () => {
    let fail = true;
    server.use(
      http.get(`${API}/api/projects/${ID}`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
      http.get(`${API}/api/projects/${ID}/links`, () =>
        HttpResponse.json({ error: 'not_found' }, { status: 404 }),
      ),
      http.post(`${API}/api/items/resolve`, () =>
        fail
          ? HttpResponse.json({ error: 'invalid_request' }, { status: 400 })
          : HttpResponse.json({ items: [{ id: ID, status: 'purged' }] }),
      ),
    );
    renderAt(`/s/${S}/projects/${ID}`);
    expect(await screen.findByText('Couldn’t check this project')).toBeVisible();
    expect(screen.queryByText('This project no longer exists')).toBeNull();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('This project no longer exists')).toBeVisible();
  });
});

describe('Row parts from the link list (Project.dc.html, WArea.dc.html)', () => {
  it('project: due date, Done and the assignee; documents edited; events date and time; Link existing', async () => {
    const p = plainProject(project(1));
    const me = '00000000-0000-4000-8000-00000000aaaa';
    const linkCalls: unknown[] = [];
    const searched: string[] = [];
    server.use(
      http.get(`${API}/api/projects/${p.id}`, () => HttpResponse.json(p)),
      http.get(`${API}/api/spaces/:id/members`, ({ request }) =>
        HttpResponse.json({
          members: new URL(request.url).searchParams.get('former')
            ? []
            : [{ userId: me, name: 'Anna Ng', email: 'a@x.test', avatarUrl: null, role: 'owner' }],
        }),
      ),
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [
            {
              ...linked(1, 'task', 'a1'),
              status: 'todo',
              version: 1,
              dueDate: '2020-01-05',
              repeatRule: null,
              assigneeId: me,
            },
            { ...linked(2, 'task', 'a2'), status: 'done', version: 1, dueDate: null },
            { ...linked(3, 'document', 'a3'), updatedAt: '2020-03-03T09:00:00.000Z' },
            {
              ...linked(4, 'event', 'a4'),
              allDay: true,
              startDate: '2030-02-07',
              startsAt: '2030-02-07T00:00:00.000Z',
              endsAt: '2030-02-08T00:00:00.000Z',
            },
          ],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/search`, ({ request }) => {
        searched.push(new URL(request.url).searchParams.get('q') ?? '');
        return HttpResponse.json({
          items: [
            {
              type: 'document',
              id: uuid(4100),
              spaceId: personalSpace.id,
              spaceName: 'Personal',
              title: 'Budget notes',
              home: 'resources',
              folderId: null,
              homePath: [],
              archived: false,
            },
          ],
          nextCursor: null,
          textSearched: true,
        });
      }),
      http.post(`${API}/api/links`, async ({ request }) => {
        linkCalls.push(await request.json());
        return HttpResponse.json(
          {
            id: uuid(7900),
            spaceId: personalSpace.id,
            from: { type: 'project', id: p.id },
            to: { type: 'document', id: uuid(4100) },
            position: 'a9',
          },
          { status: 201 },
        );
      }),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const tasks = await screen.findByRole('region', { name: 'Tasks' });
    const row1 = (await within(tasks).findByText('task 1')).closest('div')!;
    expect(within(row1).getByText('Overdue · 5 Jan 2020')).toHaveClass('text-danger');
    expect(await within(row1).findByTitle('Anna Ng')).toBeInTheDocument();
    const row2 = within(tasks).getByText('task 2').closest('div')!;
    expect(within(row2).getByText('Done')).toBeInTheDocument();
    const docs = screen.getByRole('region', { name: 'Documents' });
    expect(within(docs).getByText('Edited 3 Mar 2020')).toBeInTheDocument();
    const events = screen.getByRole('region', { name: 'Events' });
    expect(within(events).getByText(/ 7 Feb$/)).toBeInTheDocument();
    expect(within(events).getByText('All day')).toBeInTheDocument();
    // the headings' compact actions: `link` (Tasks, no duplicate `+ Add task`), `new` + `link` (Docs, Events)
    expect(within(tasks).queryByRole('button', { name: 'Add task' })).toBeNull();
    expect(within(tasks).getByRole('button', { name: 'Link existing task' })).toHaveTextContent(
      'link',
    );
    expect(within(docs).getByRole('button', { name: 'New document' })).toHaveTextContent('new');
    expect(within(docs).getByRole('button', { name: 'Link existing document' })).toHaveTextContent(
      'link',
    );
    expect(within(events).getByRole('button', { name: 'New event' })).toHaveTextContent('new');
    expect(within(events).getByRole('button', { name: 'Link existing event' })).toHaveTextContent(
      'link',
    );
    // document title supports up to 2 lines (line-clamp-2)
    expect(within(docs).getByRole('link', { name: 'document 3' })).toHaveClass('line-clamp-2');
    // compact `-` unlink buttons on linked items
    expect(within(tasks).getByRole('button', { name: 'Unlink task 1' })).toHaveTextContent('-');
    expect(within(docs).getByRole('button', { name: 'Unlink document 3' })).toHaveTextContent('-');
    expect(within(events).getByRole('button', { name: 'Unlink event 4' })).toHaveTextContent('-');
    await userEvent.click(within(docs).getByRole('button', { name: 'Link existing document' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link existing document' });
    await userEvent.type(within(dialog).getByRole('combobox'), 'bud');
    await userEvent.click(await within(dialog).findByRole('option', { name: /Budget notes/ }));
    // debounced: one search for the whole typed word
    expect(searched).toEqual(['bud']);
    await waitFor(() =>
      expect(linkCalls).toEqual([
        { from: { type: 'project', id: p.id }, to: { type: 'document', id: uuid(4100) } },
      ]),
    );
  });

  it('area: project rows with the deadline pill; task rule and "No due date"', async () => {
    const a = plainArea(area(1));
    server.use(
      http.get(`${API}/api/areas/${a.id}`, () => HttpResponse.json(a)),
      http.get(`${API}/api/areas/${a.id}/links`, () =>
        HttpResponse.json({
          projects: [
            {
              linkId: uuid(7200),
              position: 'a0',
              id: project(1).id,
              title: 'Move house',
              type: 'project',
              status: 'active',
              deadline: '2030-02-27',
            },
          ],
          items: [
            {
              ...linked(1, 'task', 'a1'),
              status: 'todo',
              version: 1,
              dueDate: null,
              repeatRule: null,
              assigneeId: null,
            },
            {
              ...linked(2, 'task', 'a2'),
              status: 'todo',
              version: 1,
              dueDate: '2030-02-01',
              repeatRule: 'FREQ=MONTHLY',
              assigneeId: null,
            },
          ],
          hiddenArchivedCount: 0,
        }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/areas/${a.id}`);
    const projects = await screen.findByRole('region', { name: 'Projects' });
    expect(await within(projects).findByText('Due 27 Feb 2030')).toBeInTheDocument();
    const tasks = screen.getByRole('region', { name: 'Tasks' });
    expect(await within(tasks).findByText('No due date')).toBeInTheDocument();
    expect(within(tasks).getByText(/ 1 Feb · monthly$/)).toBeInTheDocument();
  });
});

describe('linked task rows on narrow screens (2026-12-29)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('two lines below 600 px: title (2 lines), then the due date and the marker', async () => {
    mockMatchMedia({ width: 390 });
    const { p } = projectApi();
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [
            {
              ...linked(1, 'task', 'a1'),
              status: 'todo',
              version: 1,
              dueDate: '2030-02-01',
              repeatRule: null,
              assigneeId: null,
              home: 'inbox',
            },
          ],
          hiddenArchivedCount: 0,
        }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const title = await screen.findByRole('link', { name: 'task 1' });
    // two lines below the list's 32 rem (a container query; jsdom checks the structure)
    const row = title.closest('[class*="grid-template-areas"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.className).toContain(
      "[grid-template-areas:'handle_check_main_menu'_'._._meta_meta']",
    );
    expect(row.closest('ul')).toHaveClass('@container/list');
    expect(title).toHaveClass('line-clamp-2');
    const meta = row.querySelector('[data-part="meta"]') as HTMLElement;
    expect(within(meta).getByText(/1 Feb/)).toBeInTheDocument();
    expect(within(meta).getByRole('link', { name: /^In Inbox/ })).toBeInTheDocument();
    // one line: only the markers may be clipped, never the due date
    expect(meta.querySelector('[data-part="due"]')).toHaveClass('shrink-0');
    expect(meta.querySelector('[data-part="markers"]')).toHaveClass(
      '@min-[32rem]/list:overflow-hidden',
    );
    expect(meta.querySelector('[data-part="markers"]')).not.toContainElement(
      meta.querySelector<HTMLElement>('[data-part="due"]'),
    );
  });
});

describe('linked task rows on narrow screens: no empty second line', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('a task with no date, status or marker has no line-2 wrapper', async () => {
    mockMatchMedia({ width: 390 });
    const { p } = projectApi();
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [
            {
              ...linked(1, 'task', 'a1'),
              status: 'todo',
              version: 1,
              dueDate: null,
              repeatRule: null,
              assigneeId: null,
              home: 'tasks',
            },
          ],
          hiddenArchivedCount: 0,
        }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const title = await screen.findByRole('link', { name: 'task 1' });
    // two lines below the list's 32 rem (a container query; jsdom checks the structure)
    const row = title.closest('[class*="grid-template-areas"]') as HTMLElement;
    expect(row).not.toBeNull();
    expect(row.className).toContain(
      "[grid-template-areas:'handle_check_main_menu'_'._._meta_meta']",
    );
    expect(row.closest('ul')).toHaveClass('@container/list');
    expect(row.querySelector('[data-part="meta"]')).toBeNull();
    // a 44 px hit area around the checkbox
    expect(within(row).getByRole('checkbox').closest('label')).toHaveClass(
      '@max-[32rem]/list:-m-[14px]',
      '@max-[32rem]/list:p-[14px]',
    );
  });
});

describe('linked inbox entries (decision 64: at most 5, newest first)', () => {
  const OWNER = uuid(2001);
  const entry = (n: number, title: string, firstLine?: string) => ({
    linkId: uuid(9900 + n),
    position: `a${n}`,
    type: 'inbox' as const,
    id: uuid(9800 + n),
    title,
    ...(firstLine === undefined ? {} : { firstLine }),
  });
  const many = (count: number) =>
    Array.from({ length: count }, (_, i) => entry(i + 1, `Entry ${i + 1}`));
  const renderItems = (items: ReturnType<typeof entry>[], strip = false) =>
    render(
      <MemoryRouter>
        <InboxEntryItems spaceId={personalSpace.id} ownerId={OWNER} items={items} strip={strip} />
      </MemoryRouter>,
    );
  const section = () => screen.getByRole('region', { name: 'Inbox entries' });

  it('one row per entry, newest first; a tap on the row opens its Inbox panel; no marker inside', () => {
    renderItems([entry(1, 'Idea'), entry(2, '', 'Call back'), entry(3, '')]);
    expect(
      within(section()).getByRole('heading', { name: 'Inbox · 3 not sorted yet' }),
    ).toBeVisible();
    const rows = within(section()).getAllByRole('listitem');
    const links = rows.map((r) => within(r).getByRole('link'));
    expect(links.map((l) => l.textContent)).toEqual(['Untitled', 'Call back', 'Idea']);
    expect(links[2]).toHaveAttribute('href', `/s/${personalSpace.id}/inbox/items/${uuid(9801)}`);
    // whole-row tap: the row is the box, the link its stretched target
    expect(rows[2]).toHaveClass('relative');
    expect(links[2]!.className).toContain('after:absolute');
    expect(within(section()).queryByRole('link', { name: /^In Inbox/ })).toBeNull();
    expect(within(section()).queryByRole('link', { name: /^Show all/ })).toBeNull();
  });

  it('N > 5: collapsed to one line; Show lists the newest 5 and "Show all N in Inbox"', async () => {
    renderItems(many(7), true);
    expect(
      within(section()).getByRole('heading', { name: 'Inbox · 7 not sorted yet' }),
    ).toBeVisible();
    expect(within(section()).queryByRole('listitem')).toBeNull();
    const toggle = within(section()).getByRole('button', { name: 'Show' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(
      within(section())
        .getAllByRole('listitem')
        .map((r) => r.textContent),
    ).toEqual([7, 6, 5, 4, 3].map((n) => `Entry ${n}Inbox entry`));
    expect(within(section()).getByRole('link', { name: 'Show all 7 in Inbox' })).toHaveAttribute(
      'href',
      `/s/${personalSpace.id}/inbox?linked=${OWNER}`,
    );
    // collapsed, the toggle controls nothing (the list is not rendered)
    await userEvent.click(within(section()).getByRole('button', { name: 'Hide' }));
    expect(within(section()).getByRole('button', { name: 'Show' })).not.toHaveAttribute(
      'aria-controls',
    );
  });

  it('remembers Hide/Show per device: a remount reads the stored choice, which wins the default', async () => {
    const first = renderItems(many(2), true);
    expect(within(section()).getAllByRole('listitem')).toHaveLength(2);
    await userEvent.click(within(section()).getByRole('button', { name: 'Hide' }));
    expect(within(section()).queryByRole('listitem')).toBeNull();
    expect(localStorage.getItem(`organizer.inboxStrip.${personalSpace.id}.${OWNER}`)).toBe(
      'closed',
    );
    first.unmount();
    // a reload: still hidden from the first paint
    const second = renderItems(many(2), true);
    expect(within(section()).queryByRole('listitem')).toBeNull();
    expect(within(section()).getByRole('button', { name: 'Show' })).toBeVisible();
    second.unmount();
    // Show stored: open even with more than 5
    localStorage.setItem(`organizer.inboxStrip.${personalSpace.id}.${OWNER}`, 'open');
    renderItems(many(8));
    expect(within(section()).getAllByRole('listitem')).toHaveLength(5);
  });

  it('a broken storage falls back to the default', () => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error('denied');
    };
    try {
      renderItems(many(3));
      expect(within(section()).getAllByRole('listitem')).toHaveLength(3);
    } finally {
      Storage.prototype.getItem = get;
    }
  });
});

describe('project filter and "In Inbox" markers (P13ProjectInbox, decision 64)', () => {
  it('All / Inbox / Tasks / Documents / Events with counts; configured items carry the marker', async () => {
    const { p } = projectApi();
    server.use(
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({
          areas: [],
          items: [
            { ...linked(1, 'task', 'a1'), home: 'inbox' },
            { ...linked(2, 'task', 'a2'), home: 'tasks' },
            { ...linked(3, 'document', 'a3'), home: 'inbox' },
            { ...linked(4, 'event', 'a4'), home: 'inbox' },
            { ...linked(5, 'inbox', 'a5'), title: 'Ask the landlord', home: 'inbox' },
          ],
          hiddenArchivedCount: 0,
        }),
      ),
    );
    renderAt(`/s/${personalSpace.id}/projects/${p.id}`);
    const filter = await screen.findByRole('group', { name: 'Show' });
    expect(
      within(filter)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['All', 'Inbox · 1', 'Tasks · 2', 'Documents · 1', 'Events · 1']);
    expect(within(filter).getByRole('button', { name: 'All' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // All: the Inbox group first, then every section; markers on the unsent configured items
    expect(await screen.findByRole('region', { name: 'Inbox entries' })).toBeVisible();
    expect(
      screen.getAllByRole('link', { name: /^In Inbox: open / }).map((l) => l.getAttribute('href')),
    ).toEqual([
      `/s/${personalSpace.id}/inbox/items/${uuid(3001)}`,
      `/s/${personalSpace.id}/inbox/items/${uuid(3003)}`,
      `/s/${personalSpace.id}/inbox/items/${uuid(3004)}`,
    ]);
    // Inbox: only the neutral entries
    await userEvent.click(within(filter).getByRole('button', { name: 'Inbox · 1' }));
    expect(screen.getByRole('region', { name: 'Inbox entries' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull();
    // Tasks: only the tasks
    await userEvent.click(within(filter).getByRole('button', { name: 'Tasks · 2' }));
    expect(screen.getByRole('region', { name: 'Tasks' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Inbox entries' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Documents' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Events' })).toBeNull();
    await userEvent.click(within(filter).getByRole('button', { name: 'Events · 1' }));
    expect(screen.getByRole('region', { name: 'Events' })).toBeVisible();
    expect(screen.queryByRole('region', { name: 'Tasks' })).toBeNull();
  });
});
