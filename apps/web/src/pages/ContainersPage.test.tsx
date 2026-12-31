import type { AreaListEntry, ProjectListEntry } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { generateKeyBetween } from 'fractional-indexing';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { at, mockLayout, release, startDrag } from '../test/drag.ts';
import { area, plainArea, plainProject, project, uuid } from '../test/para-fixtures.ts';
import { AREAS_PREFS_KEY, AreasPage, PROJECTS_PREFS_KEY, ProjectsPage } from './ContainersPage.tsx';

/** The "Sort: … ▾" menu: open it and pick a sort. */
async function pickSort(label: string) {
  await userEvent.click(screen.getByRole('button', { name: /^Sort:/ }));
  await userEvent.click(await screen.findByRole('menuitemradio', { name: label }));
}

const viewerSpace = sampleSpaces[2]!;

afterEach(() => vi.restoreAllMocks());

function renderScreen(screenName: 'projects' | 'areas', spaceId = personalSpace.id) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      { path: '/s/:spaceId/projects', element: <ProjectsPage /> },
      { path: '/s/:spaceId/areas', element: <AreasPage /> },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [`/s/${spaceId}/${screenName}`] },
  );
  const result = render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { ...result, router };
}

interface Seen {
  url: URL;
  method: string;
  body: unknown;
}

/** Projects list handlers: active and completed pages by cursor; every request recorded. */
function projectsApi(
  active: ProjectListEntry[][],
  completed: ProjectListEntry[] = [],
  spaceId = personalSpace.id,
) {
  const seen: Seen[] = [];
  server.use(
    http.get(`${API}/api/spaces/${spaceId}/projects`, ({ request }) => {
      const url = new URL(request.url);
      seen.push({ url, method: 'GET', body: null });
      if (url.searchParams.get('status') === 'completed')
        return HttpResponse.json({ items: completed, nextCursor: null });
      const index = Number(url.searchParams.get('cursor') ?? '0');
      return HttpResponse.json({
        items: active[index] ?? [],
        nextCursor: index + 1 < active.length ? String(index + 1) : null,
      });
    }),
  );
  return seen;
}

const activeRequests = (seen: Seen[]) =>
  seen.filter((s) => s.url.searchParams.get('status') === 'active');

describe('Projects screen', () => {
  it('shows counts, detailed cards and the Completed group collapsed', async () => {
    projectsApi(
      [
        [
          project(1, {
            description: 'First one',
            deadline: '2020-01-01',
            openTasks: [
              {
                id: uuid(9001),
                title: 'Overdue task',
                dueDate: '2020-02-02',
                overdue: true,
                isRoutine: false,
              },
              {
                id: uuid(9002),
                title: 'Later task',
                dueDate: null,
                overdue: false,
                isRoutine: true,
              },
            ],
            openTaskCount: 14,
            docCount: 3,
            upcomingEventCount: 1,
            areas: [{ id: uuid(2001), title: 'Health' }],
          }),
          project(2),
        ],
      ],
      [project(3, { status: 'completed', completedAt: '2026-12-02T10:00:00.000Z' })],
    );
    renderScreen('projects');
    expect(await screen.findByText('2 active · 1 completed')).toBeInTheDocument();
    const card = screen.getAllByRole('article')[0]!;
    expect(within(card).getByText('Project 1')).toBeInTheDocument();
    // the header row is the Compact one: the deadline as "Overdue" (2026-12-29)
    expect(within(card).getByText('Overdue')).toHaveClass('text-danger');
    expect(within(card).getByText('Overdue task')).toBeInTheDocument();
    expect(within(card).getByText('+12 more open tasks')).toBeInTheDocument();
    expect(within(card).getByText('Health')).toBeInTheDocument();
    expect(within(card).getByText('3 docs')).toBeInTheDocument();
    expect(within(card).getByText('1 event')).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: '+12 more open tasks' })).toHaveAttribute(
      'href',
      `/s/${personalSpace.id}/projects/${uuid(1001)}`,
    );
    // the second card has nothing to show: just its header row, no body or footer
    const second = screen.getAllByRole('article')[1]!;
    expect(within(second).getByText('—')).toBeInTheDocument();
    expect(within(second).queryByText('0 docs')).toBeNull();
    expect(second.querySelector('[data-part="entry-body"]')).toBeNull();
    expect(second.querySelector('footer')).toBeNull();
    expect(second.children).toHaveLength(1);
    expect(screen.queryByRole('progressbar')).toBeNull();
    // Completed: collapsed by default
    const toggle = screen.getByRole('button', { name: /Completed \(1\)/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Project 3')).toBeNull();
    await userEvent.click(toggle);
    expect(screen.getByText('Project 3')).toBeInTheDocument();
  });

  it('asks for card data with the device zone, 100 per page, and loads the next cursor page', async () => {
    // a sort other than manual: manual order loads every page by itself (drag needs them)
    localStorage.setItem(
      PROJECTS_PREFS_KEY,
      JSON.stringify({ sort: 'deadline', order: 'asc', view: 'detailed' }),
    );
    const seen = projectsApi([[project(1)], [project(2)]]);
    renderScreen('projects');
    await screen.findByText('Project 1');
    const first = activeRequests(seen)[0]!.url.searchParams;
    expect(first.get('include')).toBe('openTasks');
    expect(first.get('tz')).toBeTruthy();
    expect(first.get('limit')).toBe('100');
    expect(first.get('sort')).toBe('deadline');
    expect(first.get('cursor')).toBeNull();
    expect(screen.getByText('1+ active · 0 completed')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('Project 2')).toBeInTheDocument();
    expect(activeRequests(seen)[1]!.url.searchParams.get('cursor')).toBe('1');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    expect(screen.getByText('2 active · 0 completed')).toBeInTheDocument();
  });

  it('sort, direction and view are stored per device and used after a reload', async () => {
    const seen = projectsApi([[project(1)]]);
    const first = renderScreen('projects');
    await screen.findByText('Project 1');
    // Manual: no direction toggle, drag handles
    expect(screen.queryByRole('button', { name: /Direction/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reorder Project 1' })).toBeInTheDocument();
    await pickSort('Title');
    expect(screen.getByRole('button', { name: 'Direction: A–Z' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reorder Project 1' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Direction: A–Z' }));
    expect(screen.getByRole('button', { name: 'Direction: Z–A' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
    await waitFor(() =>
      expect(
        activeRequests(seen).some(
          (s) =>
            s.url.searchParams.get('sort') === 'title' &&
            s.url.searchParams.get('order') === 'desc',
        ),
      ).toBe(true),
    );
    expect(JSON.parse(localStorage.getItem(PROJECTS_PREFS_KEY)!)).toEqual({
      sort: 'title',
      order: 'desc',
      view: 'compact',
    });
    first.unmount();
    seen.length = 0;
    renderScreen('projects');
    await screen.findByText('Project 1');
    expect(screen.getByRole('button', { name: 'Sort: Title' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Direction: Z–A' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Compact' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('article')).toBeNull();
    expect(activeRequests(seen)[0]!.url.searchParams.get('order')).toBe('desc');
  });

  it('the recency sorts start with Newest; a bad stored value falls back to the defaults', async () => {
    localStorage.setItem(PROJECTS_PREFS_KEY, '{"sort":"nope","order":"x","view":1}');
    projectsApi([[project(1)]]);
    renderScreen('projects');
    await screen.findByText('Project 1');
    expect(screen.getByRole('button', { name: 'Sort: Manual' })).toBeInTheDocument();
    await pickSort('Recently updated');
    expect(screen.getByRole('button', { name: 'Direction: Newest' })).toBeInTheDocument();
    await pickSort('Deadline');
    expect(screen.getByRole('button', { name: 'Direction: Soonest' })).toBeInTheDocument();
  });

  it('keyboard reorder: the handle with ArrowDown moves the project and sends the position', async () => {
    projectsApi([[project(1), project(2), project(3)]]);
    const moves: { id: string; body: unknown }[] = [];
    server.use(
      http.post(`${API}/api/projects/:id/move`, async ({ request, params }) => {
        moves.push({ id: String(params.id), body: await request.json() });
        return HttpResponse.json(plainProject(project(1)));
      }),
    );
    renderScreen('projects');
    const handle = await screen.findByRole('button', { name: 'Reorder Project 1' });
    handle.focus();
    await userEvent.keyboard('{ArrowDown}');
    const list = screen.getByRole('list', { name: 'Active projects' });
    await waitFor(() =>
      expect(
        within(list)
          .getAllByRole('heading')
          .map((h) => h.textContent),
      ).toEqual(['Project 2', 'Project 1', 'Project 3']),
    );
    expect(moves).toEqual([
      { id: project(1).id, body: { position: generateKeyBetween('a2', 'a3') } },
    ]);
    expect(screen.getByRole('button', { name: 'Reorder Project 1' })).toHaveFocus();
    expect(screen.getByText('Moved Project 1 to position 2 of 3')).toBeInTheDocument();
  });

  it('drag and drop reorder; a failed move rolls back with the toast', async () => {
    projectsApi([[project(1), project(2), project(3)]]);
    const moves: unknown[] = [];
    server.use(
      http.post(`${API}/api/projects/:id/move`, async ({ request }) => {
        moves.push(await request.json());
        return HttpResponse.json({ error: 'internal_error' }, { status: 500 });
      }),
    );
    mockLayout('two');
    renderScreen('projects');
    const list = await screen.findByRole('list', { name: 'Active projects' });
    startDrag(screen.getByRole('button', { name: 'Reorder Project 3' }), [
      at(0, 2),
      at(0, 1.5),
      at(0, -0.3),
    ]);
    act(() => release(at(0, -0.3)));
    expect(await screen.findByText('Couldn’t update. Try again')).toBeInTheDocument();
    expect(moves).toEqual([{ position: generateKeyBetween(null, 'a1') }]);
    await waitFor(() =>
      expect(
        within(list)
          .getAllByRole('heading')
          .map((h) => h.textContent),
      ).toEqual(['Project 1', 'Project 2', 'Project 3']),
    );
  });

  it('two columns by the stored column; a drag into the other column sends column and position', async () => {
    const page = [project(1), project(3, { position: 'a3' }), project(2, { column: 1 })];
    projectsApi([page]);
    const moves: unknown[] = [];
    server.use(
      http.post(`${API}/api/projects/:id/move`, async ({ request }) => {
        const body = (await request.json()) as { position: string; column: 0 | 1 };
        moves.push(body);
        // the server's order after the move: (column, position)
        page.splice(0, 3, project(3, { position: 'a3' }), project(2, { column: 1 }), {
          ...project(1),
          ...body,
        });
        return HttpResponse.json(plainProject(page[2]!));
      }),
    );
    mockLayout('two');
    renderScreen('projects');
    const list = await screen.findByRole('list', { name: 'Active projects' });
    const titles = (col: number) =>
      within(list.querySelector<HTMLElement>(`[data-column="${col}"]`)!)
        .queryAllByRole('heading')
        .map((h) => h.textContent);
    expect(titles(0)).toEqual(['Project 1', 'Project 3']);
    expect(titles(1)).toEqual(['Project 2']);
    // Project 1 under Project 2 in the right column
    startDrag(screen.getByRole('button', { name: 'Reorder Project 1' }), [
      at(0, 0),
      at(0, 0.4),
      at(1, 1),
    ]);
    // live: the placeholder already in the right column, nothing sent yet
    expect(titles(1)).toEqual(['Project 2', 'Project 1']);
    expect(list.querySelector('[data-placeholder="true"]')).toHaveTextContent('Project 1');
    expect(moves).toEqual([]);
    act(() => release(at(1, 1)));
    await waitFor(() =>
      expect(moves).toEqual([{ position: generateKeyBetween('a2', null), column: 1 }]),
    );
    expect(titles(0)).toEqual(['Project 3']);
    expect(titles(1)).toEqual(['Project 2', 'Project 1']);
  });

  it('a drop into an empty right column; keyboard ArrowRight moves to the other column', async () => {
    const page = [project(1), project(2)];
    projectsApi([page]);
    const moves: { id: string; body: unknown }[] = [];
    server.use(
      http.post(`${API}/api/projects/:id/move`, async ({ request, params }) => {
        const body = (await request.json()) as { position: string; column: 0 | 1 };
        moves.push({ id: String(params.id), body });
        const i = page.findIndex((p) => p.id === params.id);
        page[i] = { ...page[i]!, ...body };
        page.sort((x, y) => x.column - y.column || (x.position < y.position ? -1 : 1));
        return HttpResponse.json(plainProject(page.find((p) => p.id === params.id)!));
      }),
    );
    mockLayout('two');
    renderScreen('projects');
    await screen.findByRole('list', { name: 'Active projects' });
    startDrag(screen.getByRole('button', { name: 'Reorder Project 2' }), [
      at(0, 1),
      at(0, 1.3),
      at(1, 0),
    ]);
    act(() => release(at(1, 0)));
    await waitFor(() =>
      expect(moves).toEqual([{ id: project(2).id, body: { position: 'a0', column: 1 } }]),
    );
    const handle = screen.getByRole('button', { name: 'Reorder Project 1' });
    handle.focus();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() => expect(moves).toHaveLength(2));
    expect(moves[1]).toEqual({
      id: project(1).id,
      body: { position: generateKeyBetween(null, 'a0'), column: 1 },
    });
  });

  it('manual order: every page is loaded before the cards can be dragged', async () => {
    const seen = projectsApi([[project(1)], [project(2)]]);
    renderScreen('projects');
    expect(await screen.findByRole('button', { name: 'Reorder Project 2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reorder Project 1' })).toBeInTheDocument();
    expect(activeRequests(seen).map((s) => s.url.searchParams.get('cursor'))).toEqual([null, '1']);
  });

  it.each([500, 404])(
    'manual order: a next page answering %i is not retried by itself; no handles',
    async (status) => {
      let second = 0;
      server.use(
        http.get(`${API}/api/spaces/${personalSpace.id}/projects`, ({ request }) => {
          const url = new URL(request.url);
          if (url.searchParams.get('status') === 'completed')
            return HttpResponse.json({ items: [], nextCursor: null });
          if (url.searchParams.get('cursor') === null)
            return HttpResponse.json({ items: [project(1)], nextCursor: '1' });
          second++;
          return HttpResponse.json({ error: 'internal_error' }, { status });
        }),
      );
      renderScreen('projects');
      await screen.findByText('Project 1');
      // one fetch: a 5xx with the app's 3 retries, a 4xx once
      const attempts = status >= 500 ? 4 : 1;
      await waitFor(() => expect(second).toBe(attempts));
      // a fixed wait only to check that no further fetch starts by itself
      await new Promise((r) => setTimeout(r, 300));
      expect(second).toBe(attempts);
      expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
      expect(screen.getByRole('button', { name: 'Load more' })).toBeInTheDocument();
    },
  );

  it('other sorts: the cards alternate into the two columns and cannot be dragged', async () => {
    projectsApi([[project(1), project(2), project(3)]]);
    renderScreen('projects');
    await pickSort('Title');
    const list = await screen.findByRole('list', { name: 'Active projects' });
    await waitFor(() =>
      expect(
        within(list.querySelector<HTMLElement>('[data-column="1"]')!)
          .queryAllByRole('heading')
          .map((h) => h.textContent),
      ).toEqual(['Project 2']),
    );
    expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
  });

  it('creates a project with title, deadline and areas', async () => {
    projectsApi([[]]);
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, () =>
        HttpResponse.json({ items: [area(1, { title: 'Health' })], nextCursor: null }),
      ),
    );
    let created: unknown = null;
    server.use(
      http.post(`${API}/api/projects`, async ({ request }) => {
        created = await request.json();
        return HttpResponse.json(project(9, { title: 'Trip' }), { status: 201 });
      }),
    );
    renderScreen('projects');
    expect(await screen.findByText('No active projects.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'New project' }));
    const dialog = await screen.findByRole('dialog', { name: 'New project' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'Enter a title of 1 to 200 characters.',
    );
    await userEvent.type(within(dialog).getByLabelText('Title'), '  Trip ');
    const deadline = within(dialog).getByLabelText('Deadline');
    fireEvent.change(deadline, { target: { value: '2027-05-01' } });
    fireEvent.blur(deadline);
    await userEvent.click(within(dialog).getByRole('textbox', { name: 'Areas' }));
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Health' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(created).toEqual({
      spaceId: personalSpace.id,
      title: 'Trip',
      description: '',
      deadline: '2027-05-01',
      areaIds: [area(1).id],
    });
  });

  it('edit conflict: the toast names who changed it and the dialog keeps the fresh values', async () => {
    const p = project(1, { version: 3, areas: [] });
    projectsApi([[p]]);
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({ areas: [], items: [], hiddenArchivedCount: 0 }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/members`, () =>
        HttpResponse.json({
          members: [
            {
              userId: uuid(77),
              name: 'Sam Lee',
              email: 'sam@example.com',
              avatarUrl: null,
              role: 'editor',
            },
          ],
        }),
      ),
    );
    const patches: unknown[] = [];
    server.use(
      http.patch(`${API}/api/projects/${p.id}`, async ({ request }) => {
        patches.push(await request.json());
        const plain = plainProject(p);
        return HttpResponse.json(
          {
            error: 'conflict',
            current: { ...plain, version: 4, title: 'Renamed by Sam', updatedBy: uuid(77) },
            conflictingFields: ['title'],
          },
          { status: 409 },
        );
      }),
    );
    renderScreen('projects');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Project 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    const title = within(dialog).getByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Mine');
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Save' })).toBeEnabled());
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeInTheDocument();
    expect(patches).toEqual([{ baseVersion: 3, title: 'Mine' }]);
    expect(screen.getByRole('dialog', { name: 'Edit project' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Renamed by Sam');
  });

  it('edit: fields saved but the area links failed: separate message, the next save uses the new version', async () => {
    const p = project(1, { version: 3, areas: [] });
    projectsApi([[p]]);
    const patches: unknown[] = [];
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, () =>
        HttpResponse.json({ items: [area(1, { title: 'Health' })], nextCursor: null }),
      ),
      http.get(`${API}/api/projects/${p.id}/links`, () =>
        HttpResponse.json({ areas: [], items: [], hiddenArchivedCount: 0 }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/members`, () =>
        HttpResponse.json({ members: [] }),
      ),
      http.patch(`${API}/api/projects/${p.id}`, async ({ request }) => {
        const body = (await request.json()) as { baseVersion: number; title?: string };
        patches.push(body);
        return HttpResponse.json({
          ...plainProject(p),
          title: body.title ?? p.title,
          version: body.baseVersion + 1,
        });
      }),
      http.post(`${API}/api/links/batch`, () =>
        HttpResponse.json({ results: [{ error: 'archived' }] }),
      ),
    );
    renderScreen('projects');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Project 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit project' });
    const title = await within(dialog).findByLabelText('Title');
    await userEvent.clear(title);
    await userEvent.type(title, 'Renamed');
    await userEvent.click(within(dialog).getByRole('textbox', { name: 'Areas' }));
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Health' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Saved, but the areas couldn’t be updated. Try again.',
    );
    await userEvent.clear(title);
    await userEvent.type(title, 'Again');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches).toHaveLength(2));
    expect(patches).toEqual([
      { baseVersion: 3, title: 'Renamed' },
      { baseVersion: 4, title: 'Again' },
    ]);
  });

  it('delete: gone at once, the toast offers Undo (restore)', async () => {
    projectsApi([[project(1), project(2)]]);
    let restored = false;
    server.use(
      http.delete(
        `${API}/api/projects/${project(1).id}`,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.post(`${API}/api/projects/${project(1).id}/restore`, () => {
        restored = true;
        return HttpResponse.json(project(1));
      }),
    );
    renderScreen('projects');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Project 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Project 1' })).toBeNull());
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(restored).toBe(true));
  });

  it('archive: unique linked items offer keep / archive / Inbox', async () => {
    projectsApi([[project(1, { version: 2 })]]);
    let body: unknown = null;
    server.use(
      http.get(`${API}/api/projects/${project(1).id}/archive-preview`, () =>
        HttpResponse.json({ unique: 2, shared: 1 }),
      ),
      http.post(`${API}/api/projects/${project(1).id}/archive`, async ({ request }) => {
        body = await request.json();
        const plain = plainProject(project(1));
        return HttpResponse.json({ object: plain, affected: 2, shared: 1 });
      }),
    );
    renderScreen('projects');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Project 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Archive' }));
    const dialog = await screen.findByRole('dialog', { name: 'Archive project?' });
    expect(
      await within(dialog).findByText('2 linked items are not linked anywhere else.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByRole('radio', { name: 'Keep them in Resources' })).toBeChecked();
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Move them to the Inbox' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(body).toEqual({ baseVersion: 2, linkedItems: 'inbox' }));
    expect(await screen.findByText('Project archived')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
  });

  it('viewer: no drag handles or actions, "New project" disabled with a tooltip', async () => {
    projectsApi([[project(1, { spaceId: viewerSpace.id })]], [], viewerSpace.id);
    renderScreen('projects', viewerSpace.id);
    await screen.findByText('Project 1');
    expect(screen.queryByRole('button', { name: /Reorder/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Actions for/ })).toBeNull();
    const create = screen.getByRole('button', { name: 'New project' });
    expect(create).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(create);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => create.focus());
    expect(
      (await screen.findAllByText('Viewers can’t make changes in this space')).length,
    ).toBeGreaterThan(0);
  });

  it('links and unlinks areas from the menu, including creating a new area inline', async () => {
    const p1 = project(1);
    const a1 = area(1, { title: 'Health' });
    const a2 = area(2, { title: 'Home' });
    const a3 = area(3, { title: 'Finance' });
    projectsApi([[p1]]);
    let batchBody: unknown = null;
    server.use(
      http.get(`${API}/api/projects/${p1.id}/links`, () =>
        HttpResponse.json({
          areas: [
            {
              linkId: uuid(9001),
              id: a1.id,
              type: 'area',
              title: a1.title,
              position: 'a0',
              otherPosition: 'a0',
            },
          ],
          items: [],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, () =>
        HttpResponse.json({ items: [a1, a2], nextCursor: null }),
      ),
      http.post(`${API}/api/areas`, () => HttpResponse.json(plainArea(a3), { status: 201 })),
      http.post(`${API}/api/links/batch`, async ({ request }) => {
        batchBody = await request.json();
        return HttpResponse.json({ results: [] });
      }),
    );
    renderScreen('projects');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Project 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Link areas' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link areas to “Project 1”' });
    await within(dialog).findByLabelText('Health');
    // unlink Health, link Home, and create Finance inline
    await userEvent.click(within(dialog).getByLabelText('Health'));
    await userEvent.click(within(dialog).getByLabelText('Home'));
    await userEvent.type(within(dialog).getByLabelText('New area name'), 'Finance');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add area' }));
    await within(dialog).findByLabelText('Finance');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(batchBody).toEqual({
        add: [
          { from: { type: 'project', id: p1.id }, to: { type: 'area', id: a2.id } },
          { from: { type: 'project', id: p1.id }, to: { type: 'area', id: a3.id } },
        ],
        remove: [uuid(9001)],
      }),
    );
  });
});

describe('Areas screen', () => {
  function areasApi(items: AreaListEntry[]) {
    const seen: URL[] = [];
    server.use(
      http.get(`${API}/api/spaces/${personalSpace.id}/areas`, ({ request }) => {
        seen.push(new URL(request.url));
        return HttpResponse.json({ items, nextCursor: null });
      }),
    );
    return seen;
  }

  it('cards show project chips with deadlines; no Deadline sort; compact shows the project count', async () => {
    const seen = areasApi([
      area(1, {
        description: 'Body and mind',
        projects: [
          { id: uuid(1001), title: 'Run a 10k', deadline: '2027-04-10' },
          { id: uuid(1002), title: 'Sleep', deadline: null },
        ],
      }),
    ]);
    renderScreen('areas');
    expect(await screen.findByText('Body and mind')).toBeInTheDocument();
    expect(screen.getByText('1 area')).toBeInTheDocument();
    const chips = screen.getByRole('list', { name: 'Projects' });
    expect(within(chips).getByText('Run a 10k')).toBeInTheDocument();
    expect(within(chips).getByText(/10 Apr/)).toBeInTheDocument();
    expect(within(chips).getByText(/no deadline/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /^Sort:/ }));
    const options = (await screen.findAllByRole('menuitemradio')).map((o) => o.textContent);
    await userEvent.keyboard('{Escape}');
    expect(options).toEqual(['Manual', 'Title', 'Recently updated', 'Date created']);
    expect(seen[0]!.searchParams.get('status')).toBeNull();
    expect(seen[0]!.searchParams.get('include')).toBe('openTasks');
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.getByText('2 projects')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem(AREAS_PREFS_KEY)!).view).toBe('compact');
    // the Projects setting is separate
    expect(localStorage.getItem(PROJECTS_PREFS_KEY)).toBeNull();
  });

  it('Compact and Detailed share one identical header row; an empty Detailed card is only that row', async () => {
    areasApi([area(1, { title: 'Empty one' })]);
    renderScreen('areas');
    const detailed = (await screen.findByRole('article')).querySelector(
      '[data-part="entry-header"]',
    )!;
    const article = screen.getByRole('article');
    expect(article.children).toHaveLength(1);
    expect(article.querySelector('[data-part="entry-body"]')).toBeNull();
    expect(article.querySelector('footer')).toBeNull();
    expect(article.className).not.toMatch(/min-h|h-full/);
    // the same markup, generated ids aside
    const noIds = (html: string) => html.replace(/"(radix-)?_r_\w+_"/g, '"id"');
    const detailedHtml = noIds(detailed.outerHTML);
    const detailedTitle = within(detailed as HTMLElement).getByRole('heading').className;
    await userEvent.click(screen.getByRole('button', { name: 'Compact' }));
    expect(screen.queryByRole('article')).toBeNull();
    const compact = document.querySelector('[data-part="entry-header"]')!;
    expect(within(compact as HTMLElement).getByRole('heading').className).toBe(detailedTitle);
    expect(noIds(compact.outerHTML)).toBe(detailedHtml);
  });

  it('whole-row tap on cards: the title is the stretched target, controls sit above it', async () => {
    areasApi([
      area(1, {
        projects: [{ id: uuid(1001), title: 'Run a 10k', deadline: null }],
        openTasks: [
          { id: uuid(9001), title: 'Stretch', dueDate: null, overdue: false, isRoutine: false },
        ],
        openTaskCount: 1,
      }),
    ]);
    renderScreen('areas');
    const card = await screen.findByRole('article');
    expect(card).toHaveClass('relative');
    const title = within(card).getByRole('link', { name: 'Area 1' });
    expect(title).toHaveAttribute('href', `/s/${personalSpace.id}/areas/${uuid(2001)}`);
    expect(title.className).toContain('after:absolute');
    // inner controls are not inside the card's link and keep their own action
    const task = within(card).getByRole('link', { name: 'Stretch' });
    const chip = within(card).getByRole('link', { name: /Run a 10k/ });
    for (const control of [task, chip]) {
      expect(title.contains(control)).toBe(false);
      expect(control).toHaveClass('relative', 'z-10');
    }
    expect(task).toHaveAttribute('href', `/s/${personalSpace.id}/tasks/${uuid(9001)}`);
    expect(
      within(card).getByRole('button', { name: 'Actions for Area 1' }).closest('.z-10'),
    ).not.toBeNull();
  });

  it('a stored Deadline sort is not used on Areas', async () => {
    localStorage.setItem(
      AREAS_PREFS_KEY,
      JSON.stringify({ sort: 'deadline', order: 'asc', view: 'detailed' }),
    );
    const seen = areasApi([area(1)]);
    renderScreen('areas');
    await screen.findByText('Area 1');
    expect(seen[0]!.searchParams.get('sort')).toBe('manual');
  });

  it('creates an area (no deadline, no area links)', async () => {
    areasApi([]);
    let created: unknown = null;
    server.use(
      http.post(`${API}/api/areas`, async ({ request }) => {
        created = await request.json();
        const plain = plainArea(area(5, { title: 'Home' }));
        return HttpResponse.json(plain, { status: 201 });
      }),
    );
    renderScreen('areas');
    await userEvent.click(await screen.findByRole('button', { name: 'New area' }));
    const dialog = await screen.findByRole('dialog', { name: 'New area' });
    expect(within(dialog).queryByLabelText('Deadline')).toBeNull();
    await userEvent.type(within(dialog).getByLabelText('Title'), 'Home');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create area' }));
    await waitFor(() =>
      expect(created).toEqual({ spaceId: personalSpace.id, title: 'Home', description: '' }),
    );
  });

  it('links and unlinks projects from the menu, including creating a new project inline', async () => {
    const a1 = area(1);
    const p1 = project(1, { title: 'Kitchen' });
    const p2 = project(2, { title: 'Garden' });
    const p3 = project(3, { title: 'Garage' });
    areasApi([a1]);
    let batchBody: unknown = null;
    server.use(
      http.get(`${API}/api/areas/${a1.id}/links`, () =>
        HttpResponse.json({
          projects: [
            {
              linkId: uuid(9002),
              id: p1.id,
              type: 'project',
              title: p1.title,
              status: 'active',
              position: 'a0',
            },
          ],
          items: [],
          hiddenArchivedCount: 0,
        }),
      ),
      http.get(`${API}/api/spaces/${personalSpace.id}/projects`, () =>
        HttpResponse.json({ items: [p1, p2], nextCursor: null }),
      ),
      http.post(`${API}/api/projects`, () => HttpResponse.json(plainProject(p3), { status: 201 })),
      http.post(`${API}/api/links/batch`, async ({ request }) => {
        batchBody = await request.json();
        return HttpResponse.json({ results: [] });
      }),
    );
    renderScreen('areas');
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Area 1' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Link projects' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link projects to “Area 1”' });
    await within(dialog).findByLabelText('Kitchen');
    // unlink Kitchen, link Garden, and create Garage inline
    await userEvent.click(within(dialog).getByLabelText('Kitchen'));
    await userEvent.click(within(dialog).getByLabelText('Garden'));
    await userEvent.type(within(dialog).getByLabelText('New project name'), 'Garage');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add project' }));
    await within(dialog).findByLabelText('Garage');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(batchBody).toEqual({
        add: [
          { from: { type: 'project', id: p2.id }, to: { type: 'area', id: a1.id } },
          { from: { type: 'project', id: p3.id }, to: { type: 'area', id: a1.id } },
        ],
        remove: [uuid(9002)],
      }),
    );
  });
});
