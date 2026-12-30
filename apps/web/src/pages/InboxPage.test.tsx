import { ApiError } from '@organizer/shared';
import { storageErrorText } from '../api/storage.ts';
import type { TypedItem } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider, useParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
import { setToastNavigator } from '../lib/toast.ts';
import { mockMatchMedia } from '../test-media.ts';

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
  opts: {
    archiveError?: string;
    failRemove?: boolean;
    /** Ids whose kind-batch / send-batch entry fails with this code. */
    fail?: Record<string, string>;
    /** Items per Inbox page (default all on one page). */
    pageSize?: number;
    /** kind-batch answers carry this warning. */
    warn?: boolean;
    /** send-batch and kind-batch wait for this promise. */
    holdSend?: Promise<void>;
  } = {},
) {
  let items = [...initial];
  const byId = new Map(initial.map((i) => [i.id, i]));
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
  const find = (id: string) => byId.get(id)!;
  /** The item as `kind` (a type change: the fixture of that kind with the same id and title). */
  const asKind = (id: string, kind: string): TypedItem => {
    const old = items.find((i) => i.id === id) ?? find(id);
    const title = old.title || (old as { text?: string }).text?.split('\n')[0] || 'Untitled';
    const over = { id, title, version: old.version + 1 };
    const next = (
      kind === 'task'
        ? taskItem(0, over)
        : kind === 'event'
          ? eventItem(0, over)
          : kind === 'document'
            ? docItem(0, over)
            : inboxEntryItem(0, { ...over, description: '' })
    ) as TypedItem;
    items = items.map((i) => (i.id === id ? next : i));
    byId.set(id, next);
    return next;
  };
  // the links each item has (its chips): link id → { item id, owner }
  const links = new Map<string, { to: string; from: { type: string; id: string } }>();
  const titles: Record<string, string> = { [uuid(1001)]: 'Holiday', [uuid(2001)]: 'Health' };
  server.use(
    http.get(`${API}/api/spaces/:id/inbox`, ({ request }) => {
      const at = Number(new URL(request.url).searchParams.get('cursor') ?? 0);
      const size = opts.pageSize ?? 1000;
      const slice = items.slice(at, at + size);
      return HttpResponse.json({
        nextCursor: at + size < items.length ? String(at + size) : null,
        items: slice.map((i) => ({
          ...i,
          links: [...links.values()]
            .filter((l) => l.to === i.id)
            .map((l) => ({
              id: l.from.id,
              title: titles[l.from.id] ?? 'X',
              kind: l.from.type,
            })),
        })),
      });
    }),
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
      HttpResponse.json({
        inbox: items.length,
        inboxReady: items.filter((i) => (i.type as string) !== 'inbox').length,
        projects: 0,
        areas: 0,
        tasks: 0,
      }),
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
              // the API answers with the live kind (the request may leave it out)
              to: { type: 'task', ...a.to },
              position: 'a0',
            },
          })),
          ...(body.remove ?? []).map(() =>
            opts.failRemove ? { error: 'not_found' } : { ok: true },
          ),
        ],
      });
    }),
    http.post(`${API}/api/inbox-entries`, async ({ request }) => {
      const c = await record(request);
      const e = inboxEntryItem(60, { title: (c.body as { title: string }).title });
      items = [e as unknown as TypedItem, ...items];
      byId.set(e.id, e as unknown as TypedItem);
      return HttpResponse.json(e, { status: 201 });
    }),
    http.post(`${API}/api/items/kind-batch`, async ({ request }) => {
      const c = await record(request);
      await opts.holdSend;
      const body = c.body as { items: { id: string; kind: string }[] };
      return HttpResponse.json({
        results: body.items.map((e) => {
          if (opts.fail?.[e.id]) return { error: opts.fail[e.id] };
          const previousKind = (items.find((i) => i.id === e.id) ?? find(e.id)).type;
          return {
            ok: true,
            item: asKind(e.id, e.kind),
            previousKind,
            carried: [],
            warnings: opts.warn ? ['description_truncated'] : [],
          };
        }),
      });
    }),
    http.post(`${API}/api/items/send-batch`, async ({ request }) => {
      const c = await record(request);
      await opts.holdSend;
      const body = c.body as { items: { id: string }[] };
      return HttpResponse.json({
        results: body.items.map((e) => {
          if (opts.fail?.[e.id]) return { error: opts.fail[e.id] };
          const it = find(e.id);
          items = items.filter((i) => i.id !== e.id);
          return { ok: true, item: { ...it, home: 'tasks' } };
        }),
      });
    }),
    http.post(`${API}/api/items/:id/kind`, async ({ request, params }) => {
      const c = await record(request);
      const id = params.id as string;
      const previousKind = (items.find((i) => i.id === id) ?? find(id)).type;
      const item = asKind(id, (c.body as { kind: string }).kind);
      return HttpResponse.json({ item, previousKind, carried: [], warnings: [] });
    }),
    http.post(`${API}/api/tasks`, async ({ request }) => {
      const c = await record(request);
      const t = taskItem(50, { title: (c.body as { title: string }).title });
      items = [t, ...items];
      byId.set(t.id, t);
      return HttpResponse.json(t, { status: 201 });
    }),
    http.post(`${API}/api/documents`, async ({ request }) => {
      const c = await record(request);
      const d = docItem(50, { title: (c.body as { title: string }).title });
      items = [d, ...items];
      return HttpResponse.json(d, { status: 201 });
    }),
  );
  return { calls, items: () => items };
}

function Panel({ kind }: { kind: string }) {
  const params = useParams();
  return (
    <div role="dialog" aria-label="Panel" data-sheet="">
      <p>{`${kind} panel ${params.taskId ?? params.eventId ?? params.itemId ?? params.id}`}</p>
      <label>
        Panel field
        <textarea />
      </label>
      <button type="button">Panel button</button>
    </div>
  );
}

function renderInbox(spaceId = S, search = '', state?: unknown) {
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
          { path: 'items/:itemId', element: <Panel kind="item" /> },
        ],
      },
      { path: '/s/:spaceId/documents/:id', element: <Panel kind="document" /> },
      // where a toast's Open or a new project page goes
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [{ pathname: `/s/${spaceId}/inbox`, search, state }] },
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

  it('an inbox entry row: its title, else the first line of its text, else "Untitled"; opens the panel', async () => {
    inboxServer([
      inboxEntryItem(1, { title: 'Idea' }),
      inboxEntryItem(2, { description: '\n  Buy milk  \nand bread' }),
      inboxEntryItem(3, { description: '' }),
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
      expect(within(r[n]!).getByRole('link', { name: label })).toHaveAttribute(
        'href',
        `/s/${S}/inbox/items/${uuid(8501 + n)}`,
      );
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
    await userEvent.keyboard('m');
    // tasks and events have no folder (ADR-037): only the document is offered
    const dialog = await screen.findByRole('dialog', { name: 'Move “Doc 2” to…' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Recipes' }));
    expect(await screen.findByText('Moved “Doc 2” to Recipes')).toBeVisible();
    // Open goes to the folder it moved to (decision 3)
    expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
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
    await userEvent.keyboard('{Shift>}L{/Shift}');
    const dialog = await screen.findByRole('dialog', { name: 'Link & file 2 items' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Holiday' }));
    expect(await screen.findByText('Linked and filed 2 items (Holiday)')).toBeVisible();
    // a task and a document went to two places: no Open
    expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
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
    // one task filed: Open goes to it in Tasks (decision 3)
    expect(await screen.findByRole('button', { name: 'Open' })).toBeVisible();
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
    expect(await screen.findByText(`item panel ${uuid(3001)}`)).toBeVisible();
    expect(router.state.location.pathname).toBe(`/s/${S}/inbox/items/${uuid(3001)}`);
  });

  it('shortcuts are ignored while typing in the add row', async () => {
    const { calls } = inboxServer(three());
    renderInbox();
    await rows();
    await userEvent.type(screen.getByLabelText('Capture'), 'jxe');
    expect(screen.queryByText(/selected/)).toBeNull();
    expect(calls).toHaveLength(0);
    expect(isTyping(screen.getByLabelText('Capture'))).toBe(true);
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(isTyping(screen.getByRole('checkbox', { name: 'Select Task 1' }))).toBe(false);
  });

  it('quick add: Enter saves a neutral entry, "/task " a task, "/doc " a document, "/event" the event panel', async () => {
    const { calls } = inboxServer([]);
    const { router } = renderInbox();
    const input = await screen.findByLabelText('Capture');
    expect(input).toHaveAttribute('placeholder', 'Capture anything… Enter saves it as it is');
    expect(screen.getByText('/task · /event · /doc')).toBeVisible();
    await userEvent.type(input, 'Buy milk{Enter}');
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/inbox-entries',
        body: { spaceId: S, title: 'Buy milk' },
      }),
    );
    expect(await screen.findByRole('link', { name: 'Buy milk' })).toBeVisible();
    await userEvent.type(input, '/task Call Anna{Enter}');
    await waitFor(() =>
      expect(calls[1]).toMatchObject({
        path: '/api/tasks',
        // a typed, unsent item: it stays in the Inbox (ADR-037: without home a task goes to Tasks)
        body: { spaceId: S, title: 'Call Anna', home: 'inbox' },
      }),
    );
    await userEvent.type(input, '/doc Packing list{Enter}');
    await waitFor(() =>
      expect(calls[2]).toMatchObject({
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

  it('quick add: Shift+Enter saves the entry and opens it in the panel', async () => {
    inboxServer([]);
    const { router } = renderInbox();
    await userEvent.type(await screen.findByLabelText('Capture'), 'Idea{Shift>}{Enter}{/Shift}');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/inbox/items/${uuid(8560)}`),
    );
  });

  it('document rows offer Move to… in the row menu; task and event rows not', async () => {
    inboxServer(three());
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: /^Actions for / }));
    expect(screen.queryByRole('menuitem', { name: 'Move to…' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await rowAction(r[1]!, 'Move to…');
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
    for (const name of ['Ready 0', 'Type', 'Link', 'Delete'])
      expect(within(bar).getByRole('button', { name })).toBeDisabled();
    // the row buttons hide while selecting (CCBatch)
    expect(within(r[0]!).queryByRole('button', { name: /^Type of / })).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select Task 1' }));
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(within(bar).getByRole('button', { name: 'Ready 1' })).toBeEnabled();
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
    await userEvent.click(within(bar).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Inbox is empty — nice')).toBeVisible();
    await userEvent.type(screen.getByLabelText('Capture'), 'Buy milk{Enter}');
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
    expect(screen.queryByLabelText('Capture')).toBeNull();
  });
});

describe('Inbox filtered by a project or area (?linked=, "Show all N in Inbox")', () => {
  it('lists only the items linked to it, with a removable "Linked to <title>" chip', async () => {
    const home = { id: uuid(2001), title: 'Home', kind: 'area' as const };
    const a = taskItem(1, { title: 'Linked one' });
    const b = taskItem(2, { title: 'Not linked' });
    inboxServer([a, b]);
    server.use(
      http.get(`${API}/api/spaces/:id/inbox`, () =>
        HttpResponse.json({
          nextCursor: null,
          items: [
            { ...a, links: [home] },
            { ...b, links: [] },
          ],
        }),
      ),
    );
    const { router } = renderInbox(S, `?linked=${home.id}`);
    expect(await screen.findByText('Linked one')).toBeInTheDocument();
    expect(screen.queryByText('Not linked')).toBeNull();
    const chip = screen.getByRole('button', { name: 'Remove filter: Linked to Home' });
    expect(chip).toHaveTextContent('Linked to Home');
    await userEvent.click(chip);
    expect(await screen.findByText('Not linked')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('button', { name: /^Remove filter/ })).toBeNull();
  });

  it('File all ready counts and files only the visible items', async () => {
    const home = { id: uuid(2001), title: 'Home', kind: 'area' as const };
    const a = taskItem(1, { title: 'Linked one' });
    const b = taskItem(2, { title: 'Not linked' });
    const { calls } = inboxServer([a, b]);
    server.use(
      http.get(`${API}/api/spaces/:id/inbox`, () =>
        HttpResponse.json({
          nextCursor: null,
          items: [
            { ...a, links: [home] },
            { ...b, links: [] },
          ],
        }),
      ),
    );
    renderInbox(S, `?linked=${home.id}`);
    expect(await screen.findByText('Linked one')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'File all ready · 1' }));
    await waitFor(() =>
      expect(calls.find((c) => c.path === '/api/items/send-batch')?.body).toEqual({
        items: [{ id: a.id, baseVersion: a.version }],
      }),
    );
  });

  it('the chip takes the title "Show all" passed when no loaded item carries it', async () => {
    inboxServer([taskItem(1, { title: 'Elsewhere' })]);
    renderInbox(S, `?linked=${uuid(2009)}`, { linkedTitle: 'Garden' });
    expect(
      await screen.findByRole('button', { name: 'Remove filter: Linked to Garden' }),
    ).toBeVisible();
    expect(await screen.findByText('Nothing linked to it in the Inbox')).toBeVisible();
  });
});

describe('Inbox (Main.dc.html details)', () => {
  const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

  it('subtitle: the count from /counts, newest first; the footer text', async () => {
    inboxServer(three());
    renderInbox();
    expect(await screen.findByText('3 items · 3 ready · newest first')).toBeVisible();
    expect(screen.getByText(/^Capture first, decide later\./)).toBeVisible();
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

describe('Inbox Type and Ready (docs/mockups/inbox)', () => {
  const entry = (n: number, title: string) => inboxEntryItem(n, { title }) as unknown as TypedItem;
  const today = () => {
    const d = new Date();
    const p = (x: number) => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  };

  it('neutral row: Type and a disabled Ready with the hint; typed rows Ready', async () => {
    inboxServer([entry(1, 'Gym'), taskItem(2), eventItem(3), docItem(4)]);
    renderInbox();
    const r = await rows();
    const ready = within(r[0]!).getByRole('button', { name: 'Ready: Gym' });
    expect(ready).toBeDisabled();
    expect(ready).toHaveAttribute('title', 'Choose a type first');
    expect(within(r[0]!).getByRole('button', { name: 'Type of Gym' })).toHaveClass('min-w-[88px]');
    expect(ready).toHaveClass('w-[96px]');
    expect(within(r[1]!).getByRole('button', { name: 'Ready: Task 2' })).toHaveAttribute(
      'title',
      'Moves it to Tasks',
    );
    expect(within(r[2]!).getByRole('button', { name: 'Ready: Event 3' })).toHaveAttribute(
      'title',
      'Moves it to the Calendar',
    );
    const doc = within(r[3]!).getByRole('button', { name: 'Ready: Doc 4' });
    expect(doc).toHaveAttribute('aria-haspopup', 'dialog');
    expect(screen.getByRole('button', { name: 'File all ready · 3' })).toBeEnabled();
    expect(screen.getByText('4 items · 3 ready · 1 without a type · newest first')).toBeVisible();
  });

  it('Type ▾ on a neutral row: Task, Event, Document; the change sends today; stays in the Inbox', async () => {
    const { calls } = inboxServer([entry(1, 'Gym')]);
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Type of Gym' }));
    const menu = await screen.findByRole('menu', { name: 'Type' });
    expect(
      within(menu)
        .getAllByRole('menuitem')
        .map((m) => m.textContent),
    ).toEqual([
      expect.stringMatching(/^Task · T/),
      expect.stringMatching(/^Event · E/),
      expect.stringMatching(/^Document · D/),
    ]);
    await userEvent.click(within(menu).getByRole('menuitem', { name: /^Task/ }));
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/items/kind-batch',
        body: { today: today(), items: [{ id: uuid(8501), kind: 'task', baseVersion: 1 }] },
      }),
    );
    expect(await screen.findByText('“Gym” is a task now')).toBeVisible();
    const after = await rows();
    await waitFor(() =>
      expect(within(after[0]!).getByRole('button', { name: 'Ready: Gym' })).toBeEnabled(),
    );
    // a typed row offers "Inbox entry" too
    await userEvent.click(within(after[0]!).getByRole('button', { name: 'Type: Task, change' }));
    expect(await screen.findByRole('menuitem', { name: /^Inbox entry/ })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    // Undo changes it back
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({
        path: '/api/items/kind-batch',
        body: { items: [{ id: uuid(8501), kind: 'inbox', baseVersion: 2 }] },
      }),
    );
  });

  it('Ready on a task acts at once: toast "Moved … to Tasks", Undo moves it back', async () => {
    const { calls } = inboxServer([taskItem(1), docItem(2)]);
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Ready: Task 1' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('Moved “Task 1” to Tasks')).toBeVisible();
    expect(calls[0]).toMatchObject({
      path: '/api/items/send-batch',
      body: { items: [{ id: uuid(3001), baseVersion: 1 }] },
    });
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({
        path: `/api/tasks/${uuid(3001)}/move`,
        body: { home: 'inbox' },
      }),
    );
  });

  it('Ready ▾ on a document: the place picker (Resources default), then Send with folderId', async () => {
    const { calls } = inboxServer([docItem(2)]);
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Ready: Doc 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Ready · where does “Doc 2” go?' });
    expect(within(dialog).getByRole('button', { name: /^Resources/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.type(within(dialog).getByLabelText('Find a folder'), 'rec');
    await userEvent.click(await within(dialog).findByRole('button', { name: /^Recipes/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Move to Recipes' }));
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/items/send-batch',
        body: { items: [{ id: uuid(8002), baseVersion: 1, folderId: uuid(7002) }] },
      }),
    );
  });

  it('File all ready without documents: one send-batch, one toast with Undo; entries stay', async () => {
    const { calls } = inboxServer([entry(1, 'Gym'), taskItem(2), eventItem(3)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'File all ready · 2' }));
    expect(await screen.findByText('Filed 2 items')).toBeVisible();
    expect(calls).toEqual([
      expect.objectContaining({
        path: '/api/items/send-batch',
        body: {
          items: [
            { id: uuid(3002), baseVersion: 1 },
            { id: uuid(5003), baseVersion: 1 },
          ],
        },
      }),
    ]);
    await waitFor(async () => expect(await rows()).toHaveLength(1));
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.path.endsWith('/move')).map((c) => c.body)).toEqual([
        { home: 'inbox' },
        { home: 'inbox' },
      ]),
    );
  });

  it('File all ready with documents: the dialog, same place for all or one per document', async () => {
    const { calls } = inboxServer([entry(1, 'Gym'), taskItem(2), docItem(3), docItem(4)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'File all ready · 3' }));
    const dialog = await screen.findByRole('dialog', { name: 'File 3 ready items' });
    expect(within(dialog).getByText(/1 entry without a type stays in the Inbox/)).toBeVisible();
    expect(within(dialog).getByText('→ Tasks')).toBeVisible();
    expect(within(dialog).getByRole('checkbox', { name: 'Same place for all' })).toBeChecked();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Same place for all' }));
    await userEvent.click(
      within(dialog).getByRole('button', { name: 'Place for Doc 4: Resources' }),
    );
    const picker = await screen.findByRole('dialog', { name: 'Where does “Doc 4” go?' });
    await userEvent.click(await within(picker).findByRole('button', { name: /^Recipes/ }));
    await userEvent.click(within(picker).getByRole('button', { name: 'Choose Recipes' }));
    const again = await screen.findByRole('dialog', { name: 'File 3 ready items' });
    await userEvent.click(within(again).getByRole('button', { name: 'File 3 items' }));
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/items/send-batch',
        body: {
          items: [
            { id: uuid(3002), baseVersion: 1 },
            { id: uuid(8003), baseVersion: 1 },
            { id: uuid(8004), baseVersion: 1, folderId: uuid(7002) },
          ],
        },
      }),
    );
  });

  it('batch Type with mixed kinds and one conflict: the failure stays selected with its reason', async () => {
    const { calls } = inboxServer([entry(1, 'Gym'), taskItem(2), docItem(3)], {
      fail: { [uuid(8003)]: 'conflict' },
    });
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    // the neutral entry is named in the selection (CCBatch)
    expect(screen.getByText('Choose a type first')).toBeVisible();
    expect(within(bar).getByRole('button', { name: 'Ready 2' })).toBeEnabled();
    await userEvent.click(within(bar).getByRole('button', { name: 'Type' }));
    const menu = await screen.findByRole('menu', { name: 'Type for 3 items' });
    expect(within(menu).getByText('2 become tasks · 1 is already a task')).toBeVisible();
    await userEvent.click(within(menu).getByRole('menuitem', { name: /^Task/ }));
    expect(await screen.findByText('2 items are tasks now · 1 not changed')).toBeVisible();
    expect(calls[0]!.body).toMatchObject({
      items: [
        { id: uuid(8501), kind: 'task' },
        { id: uuid(3002), kind: 'task' },
        { id: uuid(8003), kind: 'task' },
      ],
    });
    expect(screen.getByText('1 selected')).toBeVisible();
    expect(screen.getByRole('checkbox', { name: 'Select Doc 3' })).toBeChecked();
    expect(screen.getByText('Not changed: edited by someone meanwhile')).toBeVisible();
    // Undo reverts only the ones that changed kind (the task was a task already)
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.at(-1)!.body).toMatchObject({ items: [{ id: uuid(8501), kind: 'inbox' }] }),
    );
  });

  it('batch Ready: the entry without a type stays selected with its reason; one Undo', async () => {
    const { calls } = inboxServer([entry(1, 'Gym'), taskItem(2), eventItem(3)], {
      fail: { [uuid(5003)]: 'not_in_inbox' },
    });
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    const bar = screen.getByRole('toolbar', { name: 'Selection' });
    await userEvent.click(within(bar).getByRole('button', { name: 'Ready 2' }));
    expect(await screen.findByText('Moved “Task 2” to Tasks · 2 not changed')).toBeVisible();
    expect(calls[0]!.body).toEqual({
      items: [
        { id: uuid(3002), baseVersion: 1 },
        { id: uuid(5003), baseVersion: 1 },
      ],
    });
    expect(screen.getByText('2 selected')).toBeVisible();
    expect(screen.getByText('Not changed: no longer in the Inbox')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
  });

  it('batch Link: links/batch for every selected item; a failure stays selected', async () => {
    const { calls } = inboxServer([entry(1, 'Gym'), taskItem(2)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await userEvent.click(
      within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', {
        name: 'Link',
      }),
    );
    const dialog = await screen.findByRole('dialog', { name: 'Link 2 items to…' });
    await userEvent.click(await within(dialog).findByRole('button', { name: 'Health' }));
    expect(await screen.findByText('Linked 2 items to Health')).toBeVisible();
    expect(calls[0]).toMatchObject({
      path: '/api/links/batch',
      body: {
        add: [
          { from: { type: 'area', id: uuid(2001) }, to: { id: uuid(8501) } },
          { from: { type: 'area', id: uuid(2001) }, to: { id: uuid(3002) } },
        ],
      },
    });
    await waitFor(() => expect(screen.queryByRole('toolbar', { name: 'Selection' })).toBeNull());
  });

  it('batch Delete: to the Trash with one Undo (restore)', async () => {
    const { calls } = inboxServer([entry(1, 'Gym'), taskItem(2)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select all' }));
    await userEvent.click(
      within(screen.getByRole('toolbar', { name: 'Selection' })).getByRole('button', {
        name: 'Delete',
      }),
    );
    expect(await screen.findByText('Moved 2 items to Trash')).toBeVisible();
    expect(calls.map((c) => `${c.method} ${c.path}`).sort()).toEqual(
      [`DELETE /api/inbox-entries/${uuid(8501)}`, `DELETE /api/tasks/${uuid(3002)}`].sort(),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith('/restore'))).toHaveLength(2));
  });
});

describe('Inbox review fixes', () => {
  it('every page is loaded: "File all ready · N" counts and files items of later pages', async () => {
    const { calls } = inboxServer([taskItem(1), taskItem(2), taskItem(3)], { pageSize: 2 });
    renderInbox();
    await userEvent.click(await screen.findByRole('button', { name: 'File all ready · 3' }));
    await waitFor(() =>
      expect(
        (calls.find((c) => c.path === '/api/items/send-batch')!.body as { items: unknown[] }).items,
      ).toHaveLength(3),
    );
  });

  it('quick add: a line over 200 characters keeps 200 as the title and the whole line as the text', async () => {
    const { calls } = inboxServer([]);
    renderInbox();
    const long = 'x'.repeat(205);
    const input = await screen.findByLabelText('Capture');
    fireEvent.change(input, { target: { value: long } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        path: '/api/inbox-entries',
        body: { title: 'x'.repeat(200), description: long },
      }),
    );
  });

  it('a type change that cut the text says so in the toast', async () => {
    inboxServer([inboxEntryItem(1, { title: 'Gym' }) as unknown as TypedItem], { warn: true });
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Type of Gym' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Task/ }));
    expect(
      await screen.findByText('“Gym” is a task now · Text was shortened to 10 000 characters'),
    ).toBeVisible();
  });

  it('while a row action runs, its Type and Ready are disabled', async () => {
    let release = () => {};
    const holdSend = new Promise<void>((r) => (release = r));
    inboxServer([taskItem(1), docItem(2)], { holdSend });
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Type: Task, change' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Event/ }));
    await waitFor(() =>
      expect(within(r[0]!).getByRole('button', { name: 'Type: Task, change' })).toBeDisabled(),
    );
    expect(within(r[0]!).getByRole('button', { name: 'Ready: Task 1' })).toBeDisabled();
    expect(within(r[1]!).getByRole('button', { name: 'Type: Document, change' })).toBeEnabled();
    release();
    await waitFor(() =>
      expect(within(r[0]!).getByRole('button', { name: 'Ready: Task 1' })).toBeEnabled(),
    );
  });
});

describe('Inbox overlapping row actions', () => {
  it("two overlapping row actions: A's buttons come back and A's failure reason is shown", async () => {
    let release = () => {};
    const holdSend = new Promise<void>((r) => (release = r));
    inboxServer([taskItem(1), docItem(2)], { holdSend, fail: { [uuid(3001)]: 'conflict' } });
    renderInbox();
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Type: Task, change' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Event/ }));
    await userEvent.click(within(r[1]!).getByRole('button', { name: 'Type: Document, change' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Task/ }));
    release();
    const a = () =>
      screen.getAllByRole('listitem').find((li) => li.textContent?.includes('Task 1'))!;
    await waitFor(() =>
      expect(within(a()).getByRole('button', { name: 'Type: Task, change' })).toBeEnabled(),
    );
    expect(within(a()).getByText('Not changed: edited by someone meanwhile')).toBeVisible();
  });
});

describe('storageErrorText', () => {
  it('a 409 conflict asks for a refresh', () => {
    expect(storageErrorText(new ApiError(409, 'conflict', null, null))).toBe(
      'Changed by someone since — refresh',
    );
  });
});

describe('Inbox toasts Open and escalate (PR 13)', () => {
  const entry = (n: number, title: string) => inboxEntryItem(n, { title }) as unknown as TypedItem;

  it('Ready of one task: the toast has Undo and Open (the task in Tasks)', async () => {
    inboxServer([taskItem(1)]);
    const { router } = renderInbox();
    setToastNavigator((to) => void router.navigate(to));
    const r = await rows();
    await userEvent.click(within(r[0]!).getByRole('button', { name: 'Ready: Task 1' }));
    const toast = await screen.findByRole('status');
    expect(await within(toast).findByText('Moved “Task 1” to Tasks')).toBeVisible();
    expect(within(toast).getByRole('button', { name: 'Undo' })).toBeVisible();
    await userEvent.click(within(toast).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks/${uuid(3001)}`));
  });

  it('File all ready: Open only when every item went to one place', async () => {
    inboxServer([taskItem(1), taskItem(2)]);
    const { router } = renderInbox();
    setToastNavigator((to) => void router.navigate(to));
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'File all ready · 2' }));
    const toast = await screen.findByRole('status');
    expect(await within(toast).findByText('Filed 2 items')).toBeVisible();
    await userEvent.click(within(toast).getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/tasks`));
  });

  it('File all ready of a task and an event: Undo, no Open (two places)', async () => {
    inboxServer([taskItem(1), eventItem(2)]);
    renderInbox();
    await rows();
    await userEvent.click(screen.getByRole('button', { name: 'File all ready · 2' }));
    const toast = await screen.findByRole('status');
    expect(await within(toast).findByText('Filed 2 items')).toBeVisible();
    expect(within(toast).getByRole('button', { name: 'Undo' })).toBeVisible();
    expect(within(toast).queryByRole('button', { name: 'Open' })).toBeNull();
  });

  it('"File all ready · N" counts with counts.inboxReady (no need to load every page)', async () => {
    inboxServer([taskItem(1)]);
    server.use(
      http.get(`${API}/api/spaces/:id/counts`, () =>
        HttpResponse.json({ inbox: 9, inboxReady: 7, projects: 0, areas: 0, tasks: 0 }),
      ),
    );
    renderInbox();
    expect(await screen.findByRole('button', { name: 'File all ready · 7' })).toBeEnabled();
  });

  /** `POST /api/items/:id/escalate`: the new project or area and the item. */
  function escalateServer() {
    const bodies: unknown[] = [];
    server.use(
      http.post(`${API}/api/items/:id/escalate`, async ({ request, params }) => {
        const body = (await request.json()) as { to: string; title: string };
        bodies.push(body);
        const made =
          body.to === 'project'
            ? { project: { ...project(9, { title: body.title }) } }
            : { area: { ...area(9, { title: body.title }) } };
        return HttpResponse.json(
          {
            ...made,
            link: {
              id: uuid(9950),
              spaceId: S,
              from: { type: body.to, id: body.to === 'project' ? project(9).id : area(9).id },
              to: { type: 'document', id: params.id },
              position: 'a0',
            },
            item: docItem(1, { id: params.id as string, title: body.title }),
          },
          { status: 201 },
        );
      }),
    );
    return bodies;
  }

  it('Create project from an inbox entry: Title, Description, Deadline, Areas; it becomes a document', async () => {
    inboxServer([entry(1, 'Move to the new flat')]);
    const bodies = escalateServer();
    const { router } = renderInbox();
    setToastNavigator((to) => void router.navigate(to));
    const r = await rows();
    await rowAction(r[0]!, 'Create project from this…');
    const dialog = await screen.findByRole('dialog', { name: 'Create project from this' });
    expect(dialog).toHaveTextContent(
      '“Move to the new flat” becomes a document and is linked to the new project.',
    );
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Move to the new flat');
    await userEvent.type(within(dialog).getByLabelText(/Description/), 'Boxes');
    await userEvent.click(within(dialog).getByLabelText('Areas'));
    await userEvent.click(await within(dialog).findByRole('checkbox', { name: 'Health' }));
    expect(within(dialog).getByRole('button', { name: 'Remove Health' })).toBeVisible();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create project' }));
    await waitFor(() =>
      expect(bodies).toEqual([
        {
          to: 'project',
          title: 'Move to the new flat',
          description: 'Boxes',
          areaIds: [area(1).id],
          baseVersion: 1,
        },
      ]),
    );
    // the new page opens; the toast "Created project “…” · Open" has no Undo
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/projects/${project(9).id}`),
    );
    const toast = await screen.findByRole('status');
    expect(within(toast).getByText('Created project “Move to the new flat”')).toBeVisible();
    expect(within(toast).getByRole('button', { name: 'Open' })).toBeVisible();
    expect(within(toast).queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('an untitled inbox entry: the form starts with its first line', async () => {
    inboxServer([
      inboxEntryItem(1, {
        title: '',
        description: '\nPlan the garden\nseeds, soil',
      }) as unknown as TypedItem,
    ]);
    escalateServer();
    renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Create project from this…');
    const dialog = await screen.findByRole('dialog', { name: 'Create project from this' });
    expect(within(dialog).getByLabelText('Title')).toHaveValue('Plan the garden');
  });

  it('Create area from a task: no deadline or areas, no baseVersion (the kind stays)', async () => {
    inboxServer([taskItem(1)]);
    const bodies = escalateServer();
    const { router } = renderInbox();
    const r = await rows();
    await rowAction(r[0]!, 'Create area from this…');
    const dialog = await screen.findByRole('dialog', { name: 'Create area from this' });
    expect(dialog).toHaveTextContent('“Task 1” stays where it is and is linked to the new area.');
    expect(within(dialog).queryByLabelText(/Deadline/)).toBeNull();
    expect(within(dialog).queryByLabelText('Areas')).toBeNull();
    await userEvent.clear(within(dialog).getByLabelText('Title'));
    expect(within(dialog).getByRole('button', { name: 'Create area' })).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText('Title'), 'Health');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Create area' }));
    await waitFor(() => expect(bodies).toEqual([{ to: 'area', title: 'Health' }]));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${S}/areas/${area(9).id}`));
  });
});

describe('Inbox on narrow and wide screens (2026-12-29)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const entry = (n: number, title: string) => inboxEntryItem(n, { title }) as unknown as TypedItem;
  const row = async (name: string) => {
    const link = await screen.findByRole('link', { name });
    return link.closest('li[data-row]') as HTMLElement;
  };

  // jsdom has no container queries: the classes and the structure (e2e/row-layout.spec.ts
  // proves the layout at 590, 700 and 1024 px)
  it('rows choose one or two lines by the list width (container query, 40 rem)', async () => {
    inboxServer([taskItem(1)]);
    renderInbox();
    const r = await row('Task 1');
    expect(r.closest('ul')).toHaveClass('@container/list');
    // two lines by default: icon, title (two lines at most) and ⋯; under it Type and Ready
    expect(r.className).toContain(
      "[grid-template-areas:'lead_main_menu'_'._chips_chips'_'._ctrl_ctrl']",
    );
    // one line from 40 rem: the title keeps 16 rem, the chips after it take what is left
    expect(r.className).toContain(
      '@min-[40rem]/list:grid-cols-[auto_minmax(16rem,max-content)_1fr_auto_auto]',
    );
    expect(r.className).toContain(
      "@min-[40rem]/list:[grid-template-areas:'lead_main_chips_ctrl_menu']",
    );
    const title = within(r).getByRole('link', { name: 'Task 1' });
    expect(title).toHaveClass('line-clamp-2', '@min-[40rem]/list:line-clamp-1');
    const line2 = r.querySelector<HTMLElement>('[data-line="2"]')!;
    expect(line2).toHaveClass('grid-cols-2', '@min-[40rem]/list:flex');
    for (const name of ['Type: Task, change', 'Ready: Task 1']) {
      const b = within(line2).getByRole('button', { name });
      expect(b).toHaveClass('@max-[40rem]/list:h-11', '@max-[40rem]/list:w-full');
    }
    expect(within(r).getByRole('button', { name: 'Type: Task, change' })).toHaveClass(
      'min-w-[88px]',
    );
    expect(within(r).getByRole('button', { name: 'Ready: Task 1' })).toHaveClass('w-[96px]');
    expect(within(r).getByRole('button', { name: 'Actions for Task 1' })).toBeInTheDocument();
  });

  it('link chips come after the title, in a cell that fits whole chips', async () => {
    const links = [1, 2, 3, 4].map((n) => ({
      id: `00000000-0000-4000-8000-00000000090${n}`,
      title: `Project ${n}`,
      kind: 'project' as const,
    }));
    inboxServer([taskItem(1)]);
    // registered after inboxServer, so it answers first: the item with four links
    server.use(
      http.get(`${API}/api/spaces/:id/inbox`, () =>
        HttpResponse.json({ nextCursor: null, items: [{ ...taskItem(1), links }] }),
      ),
    );
    renderInbox();
    const r = await row('Task 1');
    const chips = within(r).getByRole('list', { name: 'Links of Task 1' });
    const main = r.querySelector('[data-part="main"]')!;
    expect(main.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // whole chips only, then "+N" (FitChips; measured in the browser, see fit-chips.test.tsx
    // and e2e/row-layout.spec.ts); jsdom has no layout: all four are shown
    expect(within(chips).getAllByRole('listitem')).toHaveLength(4);
    expect(chips).toHaveClass('flex-wrap', '@min-[40rem]/list:flex-nowrap');
  });

  it('selection mode: the checkbox comes before the icon, no Type and Ready', async () => {
    inboxServer([taskItem(1)]);
    renderInbox();
    const r = await row('Task 1');
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const lead = r.querySelector<HTMLElement>('[data-part="lead"]')!;
    expect(lead.firstElementChild).toBe(
      within(lead).getByRole('checkbox', { name: 'Select Task 1' }),
    );
    expect(r.querySelector('[data-line="2"]')).toBeNull();
  });

  it.each([1024, 390])(
    'a disabled Ready looks disabled and keeps its hint (%i px)',
    async (width) => {
      mockMatchMedia({ width });
      inboxServer([entry(1, 'Gym'), taskItem(2)]);
      renderInbox();
      const r = await row('Gym');
      const ready = within(r).getByRole('button', { name: 'Ready: Gym' });
      expect(ready).toBeDisabled();
      expect(ready).toHaveAttribute('data-untyped');
      expect(ready).toHaveClass('bg-surface', 'text-muted', 'border-dashed');
      expect(ready).not.toHaveClass('bg-primary');
      expect(ready).toHaveAttribute('title', 'Choose a type first');
      expect(ready).toHaveAccessibleDescription('Choose a type first');
      const typed = within(await row('Task 2')).getByRole('button', { name: 'Ready: Task 2' });
      expect(typed).toHaveClass('bg-primary');
      expect(typed).not.toHaveAttribute('aria-describedby');
    },
  );

  it('quick add: the prefix hint is in the row when wide, a line under the field when narrow', async () => {
    mockMatchMedia({ width: 1024 });
    inboxServer([]);
    renderInbox();
    const field = await screen.findByLabelText('Capture');
    expect(field).toHaveAccessibleDescription('/task · /event · /doc');
    expect(screen.getByText('/task · /event · /doc')).toHaveAttribute('data-hint-place', 'row');
    expect(field.parentElement).toContainElement(screen.getByText('/task · /event · /doc'));
  });

  it('quick add narrow: short placeholder, hint below the field (not beside it)', async () => {
    mockMatchMedia({ width: 390 });
    inboxServer([]);
    renderInbox();
    const field = await screen.findByLabelText('Capture');
    const hint = screen.getByText('/task · /event · /doc');
    expect(hint).toHaveAttribute('data-hint-place', 'below');
    expect(field.parentElement).not.toContainElement(hint);
    expect(field).toHaveAccessibleDescription('/task · /event · /doc');
    expect(field).toHaveAttribute('placeholder', 'Capture anything…');
  });

  it('whole-row tap: the title link covers the row; Type, Ready and ⋯ sit above it', async () => {
    mockMatchMedia({ width: 1024 });
    inboxServer([taskItem(1)]);
    const { router } = renderInbox();
    const r = await row('Task 1');
    const link = within(r).getByRole('link', { name: 'Task 1' });
    expect(r).toHaveClass('relative');
    expect(link).toHaveClass('after:absolute', 'after:inset-0');
    for (const name of ['Type: Task, change', 'Ready: Task 1', 'Actions for Task 1'])
      expect(within(r).getByRole('button', { name })).toHaveClass('relative', 'z-10');
    link.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${S}/inbox/items/${taskItem(1).id}`),
    );
  });

  it('a disabled Ready (no type) and a busy Ready catch the tap: the item does not open', async () => {
    mockMatchMedia({ width: 390 });
    let release = () => {};
    const holdSend = new Promise<void>((r) => (release = r));
    inboxServer([entry(1, 'Gym'), taskItem(2)], { holdSend });
    const { router } = renderInbox();
    const untyped = within(await row('Gym')).getByRole('button', { name: 'Ready: Gym' });
    // above the stretched title link even while disabled (Button turns pointer events off)
    expect(untyped.className).toMatch(/(^| )disabled:pointer-events-auto( |$)/);
    expect(untyped.className).not.toMatch(/disabled:pointer-events-none/);
    await userEvent.click(untyped);
    expect(router.state.location.pathname).toBe(`/s/${S}/inbox`);
    const ready = within(await row('Task 2')).getByRole('button', { name: 'Ready: Task 2' });
    await userEvent.click(ready);
    await waitFor(() => expect(ready).toBeDisabled());
    expect(ready.className).toMatch(/(^| )disabled:pointer-events-auto( |$)/);
    await userEvent.click(ready);
    expect(router.state.location.pathname).toBe(`/s/${S}/inbox`);
    release();
  });

  it('narrow: ⋯ › Create project from this… opens the dialog, focused and usable', async () => {
    mockMatchMedia({ width: 390 });
    inboxServer([taskItem(1)]);
    renderInbox();
    const r = await row('Task 1');
    await userEvent.click(within(r).getByRole('button', { name: 'Actions for Task 1' }));
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Task 1' });
    await userEvent.click(within(sheet).getByRole('button', { name: 'Create project from this…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create project from this' });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Actions for Task 1' })).toBeNull(),
    );
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    expect(dialog.closest('[aria-hidden="true"]')).toBeNull();
    await userEvent.keyboard('X');
    expect(document.activeElement).toBeInTheDocument();
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });

  it('selection mode: a tap on the row or its title toggles it instead of opening', async () => {
    mockMatchMedia({ width: 390 });
    inboxServer([taskItem(1), taskItem(2)]);
    const { router } = renderInbox();
    const r = await row('Task 1');
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const box = within(r).getByRole('checkbox', { name: 'Select Task 1' });
    // the title is no longer stretched over the row
    expect(within(r).getByRole('link', { name: 'Task 1' })).not.toHaveClass('after:absolute');
    await userEvent.click(r.querySelector<HTMLElement>('[data-part="lead"]')!);
    expect(box).toBeChecked();
    await userEvent.click(within(r).getByRole('link', { name: 'Task 1' }));
    expect(box).not.toBeChecked();
    expect(router.state.location.pathname).toBe(`/s/${S}/inbox`);
    // the checkbox itself toggles once (no double toggle through the row)
    await userEvent.click(box);
    expect(box).toBeChecked();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('narrow: the row ⋯ opens a bottom sheet; Escape closes it and focus returns', async () => {
    mockMatchMedia({ width: 390 });
    inboxServer([taskItem(1)]);
    renderInbox();
    const r = await row('Task 1');
    const trigger = within(r).getByRole('button', { name: 'Actions for Task 1' });
    await userEvent.click(trigger);
    const sheet = await screen.findByRole('dialog', { name: 'Actions for Task 1' });
    expect(sheet).toHaveAttribute('data-menu-sheet');
    expect(within(sheet).getByRole('button', { name: 'Archive' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(trigger).toHaveFocus();
  });
});
