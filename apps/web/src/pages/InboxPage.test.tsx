import { ApiError } from '@organizer/shared';
import { storageErrorText } from '../api/storage.ts';
import type { TypedItem } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider, useParams } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, sampleMe, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { area, project, uuid } from '../test/para-fixtures.ts';
import {
  docItem,
  eventItem,
  folderNode,
  inboxEntryItem,
  taskItem,
} from '../test/storage-fixtures.ts';
import { InboxPage, isTyping } from './InboxPage.tsx';

const S = personalSpace.id;
const VIEWER = sampleSpaces[2]!.id;

interface Call {
  method: string;
  path: string;
  body: unknown;
}

/** A stateful Inbox: moves and archives take items out, Undo brings them back. */
function inboxServer(
  initial: TypedItem[],
  opts: { archiveError?: string; failRemove?: boolean } = {},
) {
  let items = [...initial];
  const calls: Call[] = [];
  const record = async (request: Request) => {
    const text = await request.text();
    const call = {
      method: request.method,
      path: new URL(request.url).pathname,
      body: text ? (JSON.parse(text) as unknown) : null,
    };
    calls.push(call);
    return call;
  };
  const find = (id: string) => initial.find((i) => i.id === id)!;
  // the links each item has (its chips): link id → { item id, owner }
  const links = new Map<string, { to: string; from: { type: string; id: string } }>();
  const titles: Record<string, string> = { [uuid(1001)]: 'Holiday', [uuid(2001)]: 'Health' };
  server.use(
    http.get(`${API}/api/spaces/:id/inbox`, () =>
      HttpResponse.json({
        items: items.map((i) => ({
          ...i,
          links: [...links.values()]
            .filter((l) => l.to === i.id)
            .map((l) => ({
              id: l.from.id,
              title: titles[l.from.id] ?? 'X',
              kind: l.from.type,
            })),
        })),
        nextCursor: null,
      }),
    ),
    http.get(`${API}/api/spaces/:id/members`, ({ request }) =>
      HttpResponse.json({
        members:
          new URL(request.url).searchParams.get('former') === 'true'
            ? [{ userId: uuid(7702), name: 'Boris', email: null, avatarUrl: null, leftAt: ts }]
            : [
                {
                  userId: uuid(7701),
                  name: 'Anna',
                  email: 'a@x.test',
                  avatarUrl: null,
                  role: 'editor',
                },
              ],
      }),
    ),
    http.get(`${API}/api/spaces/:id/counts`, () =>
      HttpResponse.json({ inbox: items.length, projects: 0, areas: 0, tasks: 0 }),
    ),
    http.delete(`${API}/api/:kind/:id`, async ({ request, params }) => {
      await record(request);
      items = items.filter((i) => i.id !== params.id);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/api/:kind/:id/restore`, async ({ request, params }) => {
      await record(request);
      items = [find(params.id as string), ...items];
      return HttpResponse.json(find(params.id as string));
    }),
    http.get(`${API}/api/spaces/:id/folders`, () =>
      HttpResponse.json({ folders: [folderNode(1), folderNode(2, 1, 'Recipes')] }),
    ),
    http.get(`${API}/api/spaces/:id/projects`, () =>
      HttpResponse.json({ items: [project(1, { title: 'Holiday' })], nextCursor: null }),
    ),
    http.get(`${API}/api/spaces/:id/areas`, () =>
      HttpResponse.json({ items: [area(1, { title: 'Health' })], nextCursor: null }),
    ),
    http.post(`${API}/api/:kind/:id/move`, async ({ request, params }) => {
      const c = await record(request);
      const body = c.body as { home?: string };
      const id = params.id as string;
      if (body.home === 'inbox') items = [find(id), ...items.filter((i) => i.id !== id)];
      else items = items.filter((i) => i.id !== id);
      return HttpResponse.json(find(id));
    }),
    http.post(`${API}/api/:kind/:id/archive`, async ({ request, params }) => {
      await record(request);
      if (opts.archiveError)
        return HttpResponse.json({ error: opts.archiveError }, { status: 409 });
      items = items.filter((i) => i.id !== params.id);
      return HttpResponse.json(find(params.id as string));
    }),
    http.post(`${API}/api/:kind/:id/unarchive`, async ({ request, params }) => {
      await record(request);
      items = [find(params.id as string), ...items];
      return HttpResponse.json(find(params.id as string));
    }),
    http.post(`${API}/api/links/batch`, async ({ request }) => {
      const c = await record(request);
      const body = c.body as {
        add?: { from: { type: string; id: string }; to: { id: string } }[];
        remove?: string[];
      };
      (body.add ?? []).forEach((a, i) => links.set(uuid(9800 + i), { to: a.to.id, from: a.from }));
      if (!opts.failRemove) for (const id of body.remove ?? []) links.delete(id);
      return HttpResponse.json({
        results: [
          ...(body.add ?? []).map((a, i) => ({
            ok: true,
            link: {
              id: uuid(9800 + i),
              spaceId: S,
              from: a.from,
              to: a.to,
              position: 'a0',
            },
          })),
          ...(body.remove ?? []).map(() =>
            opts.failRemove ? { error: 'not_found' } : { ok: true },
          ),
        ],
      });
    }),
    http.post(`${API}/api/tasks`, async ({ request }) => {
      const c = await record(request);
      const t = taskItem(50, { title: (c.body as { title: string }).title });
      items = [t, ...items];
      return HttpResponse.json(t, { status: 201 });
    }),
    http.post(`${API}/api/documents`, async ({ request }) => {
      const c = await record(request);
      const d = docItem(50, { title: (c.body as { title: string }).title });
      items = [d, ...items];
      return HttpResponse.json(d, { status: 201 });
    }),
  );
  return { calls };
}

function Panel({ kind }: { kind: string }) {
  const params = useParams();
  return (
    <div role="dialog" aria-label="Panel" data-sheet="">
      <p>{`${kind} panel ${params.taskId ?? params.eventId ?? params.id}`}</p>
      <label>
        Panel field
        <textarea />
      </label>
      <button type="button">Panel button</button>
    </div>
  );
}

function renderInbox(spaceId = S) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/inbox',
        element: <InboxPage />,
        children: [
          { path: 'tasks/:taskId', element: <Panel kind="task" /> },
          { path: 'events/:eventId', element: <Panel kind="event" /> },
        ],
      },
      { path: '/s/:spaceId/documents/:id', element: <Panel kind="document" /> },
    ],
    { initialEntries: [`/s/${spaceId}/inbox`] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router };
}

const ts = '2026-12-01T10:00:00.000Z';

/** Opens a row's "⋯" menu and picks an entry. */
async function rowAction(row: HTMLElement, name: string) {
  await userEvent.click(within(row).getByRole('button', { name: /^Actions for / }));
  await userEvent.click(await screen.findByRole('menuitem', { name }));
}

const three = () => [taskItem(1), docItem(2), eventItem(3)];
const rows = async () => {
  const list = await screen.findByRole('region', { name: 'Inbox items' });
  return within(list).findAllByRole('listitem');
};

describe('Inbox', () => {
  it('lists tasks, documents and events in the API order', async () => {
    inboxServer(three());
    renderInbox();
    const r = await rows();
    expect(r.map((x) => within(x).getByRole('link').textContent)).toEqual([
      'Task 1',
      'Doc 2',
      'Event 3',
    ]);
    expect(within(r[1]!).getByRole('link')).toHaveAttribute(
      'href',
      `/s/${S}/documents/${uuid(8002)}`,
    );
  });

  it('an inbox entry row: its title, else the first line of its text, else "Untitled"; no link', async () => {
    inboxServer([
      inboxEntryItem(1, { title: 'Idea' }),
      inboxEntryItem(2, { text: '\n  Buy milk  \nand bread' }),
      inboxEntryItem(3, { text: '' }),
      docItem(4),
    ] as unknown as TypedItem[]);
    renderInbox();
    const r = await rows();
    expect(r).toHaveLength(4);
    for (const [n, label] of [
      [0, 'Idea'],
      [1, 'Buy milk'],
      [2, 'Untitled'],
    ] as const) {
      expect(within(r[n]!).getByText(label)).toBeVisible();
      expect(within(r[n]!).queryByRole('link')).toBeNull();
    }
    expect(within(r[3]!).getByRole('link')).toHaveTextContent('Doc 4');
  });

  it('empty: "Inbox is empty — nice"', async () => {
    inboxServer([]);
    renderInbox();
    expect(await screen.findByText('Inbox is empty — nice')).toBeVisible();
  });

  it('Archive on a row: gone at once, one toast; Undo unarchives', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Archive');
    expect(await screen.findByText('Archived “Task 1”')).toBeVisible();
    expect(calls[0]).toEqual({
      method: 'POST',
      path: `/api/tasks/${uuid(3001)}/archive`,
      body: { baseVersion: 1 },
    });
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ path: `/api/tasks/${uuid(3001)}/unarchive` }),
    );
    await waitFor(async () => expect(await rows()).toHaveLength(3));
  });

  it('a refused archive brings the row back with the reason', async () => {
    inboxServer(three(), { archiveError: 'archived' });
    renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Archive');
    expect(await screen.findByText('That folder is archived and read only')).toBeVisible();
    await waitFor(async () => expect(await rows()).toHaveLength(3));
  });

  it('multi-select with Shift+click, Move to… a folder: only the documents move; one Undo', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Task 1' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select Event 3' }), { shiftKey: true });
    expect(screen.getByText('3 selected')).toBeVisible();
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Move' }));
    // tasks and events have no folder (ADR-037): only the document is offered
    const dialog = await screen.findByRole('dialog', { name: 'Move “Doc 2” to…' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Recipes' }));
    expect(await screen.findByText('Moved “Doc 2” to Recipes')).toBeVisible();
    expect(calls).toEqual([
      { method: 'POST', path: `/api/documents/${uuid(8002)}/move`, body: { folderId: uuid(7002) } },
    ]);
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.body).toEqual({ home: 'inbox' });
  });

  it('Link to… only links: the item stays in the Inbox with the chip; Undo removes the link', async () => {
    const { calls } = inboxServer([taskItem(1), docItem(2)]);
    renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Link to…');
    const dialog = await screen.findByRole('dialog', { name: 'Link “Task 1” to…' });
    expect(within(dialog).getByText(/stays where it is/)).toBeInTheDocument();
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Holiday' }));
    expect(await screen.findByText('Linked “Task 1” to Holiday')).toBeVisible();
    expect(calls.filter((c) => c.path.endsWith('/move'))).toEqual([]);
    expect(screen.getByRole('link', { name: 'Task 1' })).toBeVisible();
    const chips = await screen.findByRole('list', { name: 'Links of Task 1' });
    expect(chips).toHaveTextContent('Holiday');
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Links of Task 1' })).toBeNull());
    expect(calls.filter((c) => (c.body as { remove?: unknown })?.remove)).toEqual([
      expect.objectContaining({ body: { remove: [uuid(9800)] } }),
    ]);
    expect(calls.filter((c) => c.path.endsWith('/move'))).toEqual([]);
    expect(screen.getByRole('link', { name: 'Task 1' })).toBeVisible();
  });

  it('Select all, then Link & file: to Resources and linked; one Undo unlinks and returns', async () => {
    const { calls } = inboxServer([taskItem(1), docItem(2)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    expect(screen.getByText('2 selected')).toBeVisible();
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Link & file' }));
    const dialog = await screen.findByRole('dialog', { name: 'Link & file 2 items' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Holiday' }));
    expect(await screen.findByText('Linked and filed 2 items (Holiday)')).toBeVisible();
    expect(calls.find((c) => c.path.includes(uuid(3001)))).toEqual({
      method: 'POST',
      path: `/api/tasks/${uuid(3001)}/move`,
      body: { home: 'tasks' },
    });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Task 1' })).toBeNull());
    // the moves first, then ONE batch with both links
    const batches = calls.filter((c) => c.path === '/api/links/batch');
    expect(batches).toHaveLength(1);
    expect(batches[0]!.body).toMatchObject({
      add: [
        { from: { type: 'project', id: uuid(1001) }, to: { type: 'task', id: uuid(3001) } },
        { from: { type: 'project', id: uuid(1001) }, to: { type: 'document', id: uuid(8002) } },
      ],
    });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.filter((c) => (c.body as { remove?: unknown })?.remove)).toEqual([
        expect.objectContaining({ body: { remove: [uuid(9800), uuid(9801)] } }),
      ]),
    );
    await waitFor(() =>
      expect(calls.filter((c) => (c.body as { home?: string })?.home === 'inbox')).toHaveLength(2),
    );
    expect(await screen.findByRole('link', { name: 'Task 1' })).toBeVisible();
  });

  it('Undo of Link & file: an item whose link could not be removed is not moved back', async () => {
    const { calls } = inboxServer([taskItem(1)], { failRemove: true });
    renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Link & file');
    const dialog = await screen.findByRole('dialog', { name: 'Link & file “Task 1”' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Holiday' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Couldn’t undo 1 item. Try again')).toBeVisible();
    expect(calls.filter((c) => (c.body as { home?: string })?.home === 'inbox')).toHaveLength(0);
  });

  it('keys inside the open task panel are not Inbox shortcuts', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    await rows();
    await userEvent.keyboard('j');
    await userEvent.keyboard('{Enter}');
    const field = await screen.findByLabelText('Panel field');
    field.focus();
    await userEvent.keyboard('e');
    await userEvent.click(screen.getByRole('button', { name: 'Panel button' }));
    await userEvent.keyboard('ex');
    expect(calls).toHaveLength(0);
    expect(screen.queryByText(/selected/)).toBeNull();
  });

  it('keyboard: J/K move, X selects, E archives the selection, Esc clears', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    await rows();
    await userEvent.keyboard('j');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Task 1' })).toHaveFocus());
    await userEvent.keyboard('x');
    await userEvent.keyboard('j');
    await waitFor(() => expect(screen.getByRole('link', { name: 'Doc 2' })).toHaveFocus());
    await userEvent.keyboard('x');
    expect(screen.getByText('2 selected')).toBeVisible();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText('2 selected')).toBeNull();
    await userEvent.keyboard('x');
    await userEvent.keyboard('k');
    await userEvent.keyboard('x');
    await userEvent.keyboard('e');
    expect(await screen.findByText('Archived 2 items')).toBeVisible();
    expect(calls.map((c) => c.path).sort()).toEqual(
      [`/api/documents/${uuid(8002)}/archive`, `/api/tasks/${uuid(3001)}/archive`].sort(),
    );
  });

  it('keyboard: L, Shift+L and M open the pickers for the current row; Enter opens it', async () => {
    inboxServer(three());
    const { router } = renderInbox();
    await rows();
    await userEvent.keyboard('j');
    await userEvent.keyboard('l');
    expect(await screen.findByRole('dialog', { name: 'Link “Task 1” to…' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.keyboard('{Shift>}L{/Shift}');
    expect(await screen.findByRole('dialog', { name: 'Link & file “Task 1”' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // M on a task: nothing (no folders for tasks); on a document: the folder picker
    await userEvent.keyboard('m');
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.keyboard('j');
    await userEvent.keyboard('m');
    expect(await screen.findByRole('dialog', { name: 'Move “Doc 2” to…' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.keyboard('k');
    act(() => document.body.focus());
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByText(`task panel ${uuid(3001)}`)).toBeVisible();
    expect(router.state.location.pathname).toBe(`/s/${S}/inbox/tasks/${uuid(3001)}`);
  });

  it('shortcuts are ignored while typing in the add row', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    await rows();
    await userEvent.type(screen.getByLabelText('Add to Inbox'), 'jxe');
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(isTyping(screen.getByLabelText('Add to Inbox'))).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(isTyping(screen.getByRole('checkbox', { name: 'Select Task 1' }))).toBe(false);
  });

  it('quick add: Enter adds a task, "/doc " a document, "/event" opens the event panel', async () => {
    const { calls } = inboxServer([]);
    const { router } = renderInbox();
    const input = await screen.findByLabelText('Add to Inbox');
    await userEvent.type(input, 'Buy milk{Enter}');
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/tasks',
        // the Inbox capture stays in the Inbox (ADR-037: without home a task goes to Tasks)
        body: { spaceId: S, title: 'Buy milk', home: 'inbox' },
      }),
    );
    await userEvent.type(input, '/doc Packing list{Enter}');
    await waitFor(() =>
      expect(calls[1]).toMatchObject({
        path: '/api/documents',
        body: { title: 'Packing list', home: 'inbox' },
      }),
    );
    await userEvent.type(input, '/event Dentist{Enter}');
    expect(await screen.findByText('event panel new')).toBeVisible();
    expect(router.state.location.pathname).toBe(`/s/${S}/inbox/events/new`);
    // the typed text becomes the new event's title
    expect(router.state.location.state).toMatchObject({ panel: true, title: 'Dentist' });
  });

  it('every document row has a visible Move to… button; task and event rows none', async () => {
    inboxServer(three());
    renderInbox();
    const r = await rows();
    expect(within(r[0]!).queryByRole('button', { name: 'Move to…' })).toBeNull();
    expect(within(r[2]!).queryByRole('button', { name: 'Move to…' })).toBeNull();
    await userEvent.click(within(r[1]!).getByRole('button', { name: 'Move to…' }));
    expect(await screen.findByRole('dialog', { name: /^Move “.+” to…$/ })).toBeVisible();
  });

  it('Select: checkboxes and the bottom action bar appear; Esc leaves selection mode', async () => {
    inboxServer(three());
    renderInbox();
    const r = await rows();
    expect(within(r[0]!).queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    for (const name of ['Link to…', 'Link & file', 'Move', 'Archive'])
      expect(within(bar).getByRole('button', { name })).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Task 1' }));
    expect(screen.getByText('1 selected')).toBeVisible();
    // Move needs a document in the selection
    expect(within(bar).getByRole('button', { name: 'Move' })).toBeDisabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Doc 2' }));
    expect(within(bar).getByRole('button', { name: 'Move' })).toBeEnabled();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Doc 2' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull());
    expect(screen.queryByRole('checkbox', { name: 'Select Task 1' })).toBeNull();
    // Cancel selection in the header leaves it too
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel selection' }));
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull();
  });

  it('a bulk action that empties the list ends selection mode; new items show no checkboxes', async () => {
    inboxServer([taskItem(1), docItem(2)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Archive' }));
    expect(await screen.findByText('Inbox is empty — nice')).toBeVisible();
    await userEvent.type(screen.getByLabelText('Add to Inbox'), 'Buy milk{Enter}');
    expect(await screen.findByRole('link', { name: 'Buy milk' })).toBeVisible();
    expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Select' })).toBeVisible();
  });

  it('viewer: no add row, no checkboxes, no actions', async () => {
    inboxServer(three());
    renderInbox(VIEWER);
    const r = await rows();
    expect(within(r[0]!).queryByRole('checkbox')).toBeNull();
    expect(within(r[0]!).queryByRole('button')).toBeNull();
    expect(screen.queryByLabelText('Add to Inbox')).toBeNull();
  });
});

describe('Inbox (Main.dc.html details)', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  it('subtitle: the count from /counts, newest first; the footer text', async () => {
    inboxServer(three());
    renderInbox();
    expect(await screen.findByText('3 items waiting to be sorted · newest first')).toBeVisible();
    expect(
      screen.getByText(
        'Items you capture or add here stay here. Move them to Resources, or link them to a project or area.',
      ),
    ).toBeVisible();
  });

  it('row meta: kind, added time and, for recent items, who added it', async () => {
    inboxServer([
      taskItem(1, { createdAt: ago(10 * 60_000), createdBy: sampleMe.id }),
      docItem(2, { createdAt: ago(61 * 60_000), createdBy: uuid(7701) }),
      docItem(3, { createdAt: ago(5 * 60_000), createdBy: uuid(7702) }),
      taskItem(4, { createdAt: ago(3 * 86_400_000), createdBy: sampleMe.id }),
    ]);
    renderInbox();
    expect(await screen.findByText('Task · added 10 min ago by you')).toBeVisible();
    expect(await screen.findByText('Document · added 1 h ago by Anna')).toBeVisible();
    expect(await screen.findByText('Document · added 5 min ago by Boris')).toBeVisible();
    expect(screen.getByText(/^Task · added \d+ days ago$/)).toBeVisible();
  });

  it('capture type dropdown: Document adds a document and opens the editor; Event opens the sheet', async () => {
    const { calls } = inboxServer([]);
    const { router } = renderInbox();
    const input = await screen.findByLabelText('Add to Inbox');
    expect(input).toHaveAttribute('placeholder', 'Capture a task, note or event… (Enter to save)');
    await userEvent.click(screen.getByRole('button', { name: 'Type: Task' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Document' }));
    expect(screen.getByRole('button', { name: 'Type: Document' })).toHaveTextContent('Document');
    await userEvent.type(input, 'Packing list{Enter}');
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/documents',
        body: { title: 'Packing list', home: 'inbox' },
      }),
    );
    expect(await screen.findByText(`document panel ${uuid(8050)}`)).toBeVisible();
    await act(() => router.navigate(`/s/${S}/inbox`));
    await userEvent.click(await screen.findByRole('button', { name: 'Type: Task' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Event' }));
    await userEvent.type(screen.getByLabelText('Add to Inbox'), 'Dentist{Enter}');
    expect(await screen.findByText('event panel new')).toBeVisible();
  });

  it('row menu Delete: to the Trash with Undo (restore)', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Delete');
    expect(await screen.findByText('Moved “Task 1” to Trash')).toBeVisible();
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: `/api/tasks/${uuid(3001)}` });
    await waitFor(async () => expect(await rows()).toHaveLength(2));
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ path: `/api/tasks/${uuid(3001)}/restore` }),
    );
  });

  it('the keyboard help hides behind "?" (button and key)', async () => {
    inboxServer(three());
    renderInbox();
    await rows();
    expect(screen.queryByText(/^Keys:/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Keyboard shortcuts' }));
    expect(screen.getByText(/^Keys:/)).toBeInTheDocument();
    await userEvent.keyboard('?');
    expect(screen.queryByText(/^Keys:/)).toBeNull();
  });
});

describe('storageErrorText', () => {
  it('a 409 conflict asks for a refresh', () => {
    expect(storageErrorText(new ApiError(409, 'conflict', null, null))).toBe(
      'Changed by someone since — refresh',
    );
  });
});
