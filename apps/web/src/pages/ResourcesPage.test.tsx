import { area, project } from '../test/para-fixtures.ts';
import { generateKeyBetween } from 'fractional-indexing';
import type { ResourceEntry } from '@organizer/shared';
import { createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, personalSpace, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { uuid } from '../test/para-fixtures.ts';
import {
  docItem,
  folderEntry,
  folderNode,
  itemEntry,
  linkEntry,
} from '../test/storage-fixtures.ts';
import { ResourcesPage, folderCountLabel, sortEntries } from './ResourcesPage.tsx';

const S = personalSpace.id;
const F1 = uuid(7001);
const F2 = uuid(7002);

interface Call {
  method: string;
  path: string;
  body: unknown;
}

const tree = [
  folderNode(1, null, 'Travel'),
  folderNode(2, 1, 'Japan'),
  folderNode(3, null, 'Home'),
];

function resourcesServer(
  byFolder: Record<string, ResourceEntry[]>,
  errors: { folderMove?: string; itemMove?: string } = {},
) {
  const calls: Call[] = [];
  const record = async (request: Request) => {
    const text = await request.text();
    const c = {
      method: request.method,
      path: new URL(request.url).pathname,
      body: text ? (JSON.parse(text) as unknown) : null,
    };
    calls.push(c);
    return c;
  };
  server.use(
    http.get(`${API}/api/spaces/:id/resources`, ({ request }) => {
      const key = new URL(request.url).searchParams.get('folderId') ?? 'root';
      const items = byFolder[key];
      if (!items) return HttpResponse.json({ error: 'not_found' }, { status: 404 });
      return HttpResponse.json({ items, nextCursor: null });
    }),
    http.get(`${API}/api/spaces/:id/folders`, () => HttpResponse.json({ folders: tree })),
    http.post(`${API}/api/folders`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(folderEntry(folderNode(9, null, 'New')), { status: 201 });
    }),
    http.patch(`${API}/api/folders/:id`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(folderEntry(folderNode(3, null, 'Renamed')));
    }),
    http.delete(`${API}/api/folders/:id`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
    http.post(`${API}/api/folders/:id/restore`, async ({ request }) => {
      await record(request);
      return HttpResponse.json(folderEntry(folderNode(3, null, 'Home')));
    }),
    http.post(`${API}/api/folders/:id/move`, async ({ request }) => {
      await record(request);
      if (errors.folderMove)
        return HttpResponse.json({ error: errors.folderMove }, { status: 422 });
      return HttpResponse.json(folderEntry(folderNode(3, 1, 'Home')));
    }),
    http.post(`${API}/api/:kind/:id/move`, async ({ request }) => {
      await record(request);
      if (errors.itemMove) return HttpResponse.json({ error: errors.itemMove }, { status: 409 });
      return HttpResponse.json(docItem(1, { home: 'resources', folderId: F1 }));
    }),
  );
  return { calls };
}

function renderAt(path: string) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const router = createMemoryRouter(
    [
      { path: '/s/:spaceId/resources', element: <ResourcesPage /> },
      { path: '/s/:spaceId/resources/f/:folderId', element: <ResourcesPage /> },
      { path: '*', element: <p>elsewhere</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <AppProviders api={api} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router };
}

const root = (): ResourceEntry[] => [
  itemEntry(docItem(1, { title: 'Packing' })),
  folderEntry(tree[0]!, { folderCount: 3, itemCount: 8 }),
  itemEntry(docItem(2, { title: 'Flight notes' })),
  folderEntry(tree[2]!),
];

const contents = async () => {
  const region = await screen.findByRole('region', { name: 'Folder contents' });
  return within(region).findAllByRole('listitem');
};

/** HTML drag and drop in jsdom (a DataTransfer stand-in). */
function drag(from: HTMLElement, to: HTMLElement) {
  const dataTransfer = { setData: () => undefined, effectAllowed: '', dropEffect: '' };
  fireEvent.dragStart(from, { dataTransfer });
  const over = createEvent.dragOver(to, { dataTransfer });
  fireEvent(to, over);
  fireEvent.drop(to, { dataTransfer });
  fireEvent.dragEnd(from, { dataTransfer });
}

describe('folderCountLabel', () => {
  it('follows the mockup wording', () => {
    expect(folderCountLabel({ folderCount: 0, itemCount: 12 })).toBe('12 items');
    expect(folderCountLabel({ folderCount: 3, itemCount: 8 })).toBe('3 folders, 8 items');
    expect(folderCountLabel({ folderCount: 1, itemCount: 0 })).toBe('1 folder');
    expect(folderCountLabel({ folderCount: 0, itemCount: 1 })).toBe('1 item');
    expect(folderCountLabel({ folderCount: 0, itemCount: 0 })).toBe('0 items');
  });
});

describe('Resources', () => {
  it('root: subfolders first, then items, in the API order (Manual)', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    const rows = await contents();
    expect(rows.map((r) => within(r).getAllByRole('link')[0]!.textContent)).toEqual([
      'Travel',
      'Home',
      'Packing',
      'Flight notes',
    ]);
    expect(screen.getByRole('heading', { name: 'Resources' })).toBeVisible();
  });

  it('folder cards: a "Folders" grid with the folder and item counts, then the items', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    const folders = await screen.findByRole('region', { name: 'Folders' });
    const cards = within(folders).getAllByRole('listitem');
    expect(cards.map((c) => within(c).getByRole('link').textContent)).toEqual(['Travel', 'Home']);
    await waitFor(() => expect(within(cards[0]!).getByText('3 folders, 8 items')).toBeVisible());
    expect(within(cards[1]!).getByText('0 items')).toBeVisible();
    const items = screen.getByRole('region', { name: 'Items · 2' });
    expect(within(items).getAllByRole('listitem')).toHaveLength(2);
    // row meta and the footer (WResources.dc.html)
    expect(within(items).getAllByText(/^Document · /)).toHaveLength(2);
    expect(screen.getByText(/^Resources is where items are stored\./)).toBeInTheDocument();
  });

  it('item rows: the title takes two lines below the list width of 25 rem (container query)', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    const items = await screen.findByRole('region', { name: 'Items · 2' });
    const list = within(items).getByRole('list');
    expect(list).toHaveClass('@container/list');
    const title = within(list).getAllByRole('link')[0]!;
    expect(title).toHaveClass('line-clamp-2', '@min-[25rem]/list:line-clamp-1');
    expect(title).not.toHaveClass('truncate');
  });

  it('sort: the "Sort: Manual" menu picks Title and shows the direction', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    await contents();
    await userEvent.click(screen.getByRole('button', { name: 'Sort: Manual' }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Title' }));
    expect(await screen.findByRole('button', { name: 'Sort: Title' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Direction: A–Z' })).toBeVisible();
    const rows = await contents();
    expect(rows.map((r) => within(r).getAllByRole('link')[0]!.textContent)).toEqual([
      'Home',
      'Travel',
      'Flight notes',
      'Packing',
    ]);
  });

  it('a folder: breadcrumb from the tree, links marked as links', async () => {
    resourcesServer({
      [F2]: [
        itemEntry(docItem(3, { title: 'Tokyo' }), F2),
        linkEntry(docItem(4, { title: 'Visa' }), 1),
      ],
    });
    renderAt(`/s/${S}/resources/f/${F2}`);
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    await waitFor(() =>
      expect(within(crumbs).getByRole('link', { name: 'Travel' })).toHaveAttribute(
        'href',
        `/s/${S}/resources/f/${F1}`,
      ),
    );
    expect(within(crumbs).getByText('Japan')).toHaveAttribute('aria-current', 'page');
    const rows = await contents();
    expect(within(rows[1]!).getByText('Link')).toBeVisible();
    expect(within(rows[0]!).queryByText('Link')).toBeNull();
  });

  it('opening a folder navigates into it', async () => {
    resourcesServer({ root: root(), [F1]: [] });
    const { router } = renderAt(`/s/${S}/resources`);
    await userEvent.click(await screen.findByRole('link', { name: 'Travel' }));
    expect(router.state.location.pathname).toBe(`/s/${S}/resources/f/${F1}`);
    expect(await screen.findByText('This folder is empty.')).toBeVisible();
  });

  it('a folder that is gone: the message and the way back', async () => {
    resourcesServer({ root: [] });
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({ items: [{ id: uuid(7999), status: 'purged' }] }),
      ),
    );
    renderAt(`/s/${S}/resources/f/${uuid(7999)}`);
    expect(await screen.findByText('This folder no longer exists')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Go to Resources' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('a folder in the trash offers "Open in trash"', async () => {
    resourcesServer({ root: [] });
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [{ id: uuid(7999), status: 'trashed', type: 'folder', title: 'Old', spaceId: S }],
        }),
      ),
    );
    renderAt(`/s/${S}/resources/f/${uuid(7999)}`);
    expect(await screen.findByText('This folder is in the trash')).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Open in trash' })).toHaveAttribute(
      'href',
      `/s/${S}/trash`,
    );
  });

  it('an archived folder: "This folder is archived" with Open Archive', async () => {
    resourcesServer({ root: [] });
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [{ id: uuid(7998), status: 'archived', type: 'folder', title: 'Old', spaceId: S }],
        }),
      ),
    );
    renderAt(`/s/${S}/resources/f/${uuid(7998)}`);
    expect(await screen.findByText('This folder is archived')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open Archive' })).toHaveAttribute(
      'href',
      `/s/${S}/archive`,
    );
  });

  it('New folder creates it in the current folder', async () => {
    const { calls } = resourcesServer({ [F1]: [] });
    renderAt(`/s/${S}/resources/f/${F1}`);
    await userEvent.click(await screen.findByRole('button', { name: 'New folder' }));
    const dialog = await screen.findByRole('dialog', { name: 'New folder' });
    await userEvent.type(within(dialog).getByLabelText('Folder name'), 'Kyoto{Enter}');
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'POST',
        path: '/api/folders',
        body: { spaceId: S, title: 'Kyoto', parentId: F1 },
      }),
    );
  });

  it('Rename sends the base version; Delete moves it to Trash with Undo', async () => {
    const { calls } = resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    await contents();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Home' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rename folder' });
    const input = within(dialog).getByLabelText('Folder name');
    expect(input).toHaveValue('Home');
    await userEvent.clear(input);
    await userEvent.type(input, 'House{Enter}');
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/folders/${uuid(7003)}`,
        body: { baseVersion: 1, title: 'House' },
      }),
    );
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Home' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Moved “Home” to Trash')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ path: `/api/folders/${uuid(7003)}/restore` }),
    );
  });

  it('drag an item onto a folder moves it there, with Undo', async () => {
    const { calls } = resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    const rows = await contents();
    drag(rows[3]!, rows[0]!); // Flight notes → Travel
    expect(await screen.findByText('Moved “Flight notes” to Travel')).toBeVisible();
    expect(calls[0]).toEqual({
      method: 'POST',
      path: `/api/documents/${uuid(8002)}/move`,
      body: { folderId: F1 },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]?.body).toEqual({ home: 'resources' }));
  });

  it('drag a folder onto a folder: moved with a toast; Undo moves it back; onto its parent: nothing', async () => {
    const { calls } = resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    const rows = await contents();
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    drag(rows[1]!, within(crumbs).getByRole('link', { name: 'Resources' })); // already at the root
    drag(rows[1]!, rows[0]!); // Home → Travel
    expect(await screen.findByText('Moved “Home” to Travel')).toBeVisible();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ parentId: F1 });
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(calls[1]?.body).toEqual({ parentId: null, position: 'a3' }));
  });

  it.each([
    ['cycle', 'A folder can’t go inside itself or its subfolders'],
    ['folder_too_deep', 'Folders can be at most 20 levels deep'],
  ])(
    'drag a folder onto a folder: the API refuses (%s) and the reason is shown',
    async (code, text) => {
      const { calls } = resourcesServer({ root: root() }, { folderMove: code });
      renderAt(`/s/${S}/resources`);
      const rows = await contents();
      drag(rows[1]!, rows[0]!); // Home → Travel
      expect(await screen.findByText(text)).toBeVisible();
      expect(calls[0]).toEqual({
        method: 'POST',
        path: `/api/folders/${uuid(7003)}/move`,
        body: { parentId: F1 },
      });
    },
  );

  it('drag an item onto the breadcrumb root; a refused move shows the reason', async () => {
    const { calls } = resourcesServer(
      { [F1]: [itemEntry(docItem(5, { title: 'Map' }), F1)] },
      { itemMove: 'parent_trashed' },
    );
    renderAt(`/s/${S}/resources/f/${F1}`);
    const rows = await contents();
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    drag(rows[0]!, within(crumbs).getByRole('link', { name: 'Resources' }));
    expect(await screen.findByText('That folder is in the Trash')).toBeVisible();
    expect(calls[0]?.body).toEqual({ home: 'resources' });
  });

  it('an item row ⋯ has Change type › and Create project / area first; a folder row not (PR 13)', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    await contents();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Packing' }));
    expect((await screen.findAllByRole('menuitem')).map((m) => m.textContent)).toEqual([
      'Change type',
      'Create project from this…',
      'Create area from this…',
      'Move to…',
      'Archive',
      'Delete',
    ]);
    await userEvent.click(screen.getByRole('menuitem', { name: /Change type/ }));
    expect(await screen.findByRole('menu', { name: 'Change type' })).toHaveTextContent(
      'It will move back to the Inbox',
    );
    await userEvent.keyboard('{Escape}');
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Travel' }));
    await screen.findAllByRole('menuitem');
    expect(screen.queryByRole('menuitem', { name: /Change type/ })).toBeNull();
  });

  it('drag onto a folder: the toast opens that folder (Open)', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    const rows = await contents();
    drag(rows[3]!, rows[0]!);
    expect(await screen.findByText('Moved “Flight notes” to Travel')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Open' })).toBeVisible();
  });

  it('Move to… on a folder offers neither itself nor its subfolders', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    await contents();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Move to…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move “Travel” to…' });
    await within(dialog).findByRole('button', { name: 'Home' });
    expect(within(dialog).queryByRole('button', { name: 'Travel' })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Japan' })).toBeNull();
  });

  it('sorts: Title A–Z keeps folders first', () => {
    const sorted = sortEntries(root(), { sort: 'title', order: 'asc' });
    expect(sorted.map((e) => (e.entry === 'link' ? e.item.title : e.title))).toEqual([
      'Home',
      'Travel',
      'Flight notes',
      'Packing',
    ]);
  });
});

describe('Resources: Delete from the list (PA-19)', () => {
  const trashCalls = () => {
    const calls: string[] = [];
    server.use(
      http.delete(`${API}/api/documents/:id`, ({ request }) => {
        calls.push(`DELETE ${new URL(request.url).pathname}`);
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API}/api/documents/:id/restore`, ({ request }) => {
        calls.push(`POST ${new URL(request.url).pathname}`);
        return HttpResponse.json(docItem(2, { home: 'resources' }));
      }),
    );
    return calls;
  };

  it.each([
    ['the root', `/s/${S}/resources`, 'root'],
    ['a folder', `/s/${S}/resources/f/${F1}`, F1],
  ])(
    'a document row in %s: Delete next to Archive, to the Trash with Undo',
    async (_w, path, key) => {
      resourcesServer({
        [key]: [itemEntry(docItem(2, { title: 'Flight notes', home: 'resources' }))],
      });
      const calls = trashCalls();
      renderAt(path);
      await contents();
      await userEvent.click(screen.getByRole('button', { name: 'Actions for Flight notes' }));
      const items = (await screen.findAllByRole('menuitem')).map((m) => m.textContent);
      expect(items.slice(-3)).toEqual(['Move to…', 'Archive', 'Delete']);
      await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
      expect(await screen.findByText('Moved “Flight notes” to Trash')).toBeVisible();
      expect(calls).toEqual([`DELETE /api/documents/${uuid(8002)}`]);
      await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
      await waitFor(() =>
        expect(calls).toEqual([
          `DELETE /api/documents/${uuid(8002)}`,
          `POST /api/documents/${uuid(8002)}/restore`,
        ]),
      );
    },
  );

  it('a folder card: Delete at once (no confirmation, as elsewhere), toast with Undo', async () => {
    const { calls } = resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    await contents();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Travel' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Moved “Travel” to Trash')).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls[0]).toMatchObject({ method: 'DELETE', path: `/api/folders/${uuid(7001)}` });
  });

  it('a refused Delete: the row comes back and the toast names the reason (c5)', async () => {
    resourcesServer({
      root: [itemEntry(docItem(2, { title: 'Flight notes', home: 'resources' }))],
    });
    server.use(
      http.delete(`${API}/api/documents/:id`, () =>
        HttpResponse.json({ error: 'forbidden' }, { status: 403 }),
      ),
    );
    renderAt(`/s/${S}/resources`);
    await contents();
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Flight notes' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Viewers can’t make changes in this space')).toBeVisible();
    expect(await screen.findByRole('link', { name: 'Flight notes' })).toBeVisible();
  });

  it('viewer: no row menus, so no Delete', async () => {
    resourcesServer({ root: root() });
    renderAt(`/s/${sampleSpaces[2]!.id}/resources`);
    await contents();
    expect(screen.queryByRole('button', { name: /^Actions for / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Unlink / })).toBeNull();
  });

  it('linked item row has a compact `-` unlink button that calls DELETE /api/links/:id', async () => {
    const linkId = uuid(8100);
    const deleted: string[] = [];
    resourcesServer({
      [F1]: [
        {
          entry: 'link',
          linkId,
          position: 'a0',
          item: docItem(9, { title: 'Linked guide', home: 'resources' }),
        },
      ],
    });
    server.use(
      http.delete(`${API}/api/links/:id`, ({ params }) => {
        deleted.push(params.id as string);
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderAt(`/s/${S}/resources/f/${F1}`);
    const btn = await screen.findByRole('button', { name: 'Unlink Linked guide' });
    expect(btn).toHaveTextContent('-');
    await userEvent.click(btn);
    await waitFor(() => expect(deleted).toEqual([linkId]));
  });
});

describe('Stage 7 (#31, #35, #36): manual reorder, multi-select, and Filter popover', () => {
  it('#31: shows drag handles in Manual sort and persists keyboard reorder for items and folders', async () => {
    const { calls } = resourcesServer({ root: root() });
    renderAt(`/s/${S}/resources`);
    await contents();

    // Drag handles appear in Manual sort
    const docHandle = screen.getByRole('button', { name: 'Reorder Packing' });
    docHandle.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/documents/${uuid(8001)}/move`,
        body: { position: generateKeyBetween('a2', null) },
      }),
    );

    const folderHandle = screen.getByRole('button', { name: 'Reorder Travel' });
    folderHandle.focus();
    await userEvent.keyboard('{ArrowDown}');
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: `/api/folders/${F1}/move`,
        body: { position: generateKeyBetween('a3', null) },
      }),
    );

    // Switching to Title sort hides drag handles
    await userEvent.click(screen.getByRole('button', { name: /Sort: Manual/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Title' }));
    expect(screen.queryByRole('button', { name: 'Reorder Packing' })).toBeNull();
  });

  it('#35: Select mode enables checkboxes, Select all, and batch Archive/Delete', async () => {
    const deleted: string[] = [];
    resourcesServer({
      root: [
        itemEntry(docItem(1, { title: 'Packing', home: 'resources' })),
        itemEntry(docItem(2, { title: 'Flight notes', home: 'resources' })),
      ],
    });
    server.use(
      http.delete(`${API}/api/documents/:id`, ({ params }) => {
        deleted.push(String(params.id));
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderAt(`/s/${S}/resources`);
    await contents();

    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const toolbar = screen.getByRole('toolbar', { name: 'Selection' });
    expect(within(toolbar).getByText('0 selected')).toBeInTheDocument();

    await userEvent.click(within(toolbar).getByRole('checkbox', { name: 'Select all' }));
    expect(within(toolbar).getByText('2 selected')).toBeInTheDocument();

    await userEvent.click(within(toolbar).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(deleted).toEqual([uuid(8001), uuid(8002)]));
  });

  it('#36: Filter button filters by Area/Project and switches Compact vs With descriptions', async () => {
    const a1 = area(2001, { title: 'Health' });
    const p1 = project(1001, { title: 'Launch' });
    resourcesServer({
      root: [
        {
          ...itemEntry(docItem(1, { title: 'Packing', description: 'Bring warm coat' })),
          links: [{ id: a1.id, title: 'Health', kind: 'area' }],
        } as ResourceEntry,
        {
          ...itemEntry(docItem(2, { title: 'Roadmap', description: 'Q1 milestones' })),
          links: [{ id: p1.id, title: 'Launch', kind: 'project' }],
        } as ResourceEntry,
      ],
    });
    server.use(
      http.get(`${API}/api/spaces/${S}/areas`, () =>
        HttpResponse.json({ items: [a1], nextCursor: null }),
      ),
      http.get(`${API}/api/spaces/${S}/projects`, () =>
        HttpResponse.json({ items: [p1], nextCursor: null }),
      ),
    );
    renderAt(`/s/${S}/resources`);
    await contents();

    // Compact view hides descriptions initially
    expect(screen.queryByText('Bring warm coat')).toBeNull();

    // Open Filter popover
    await userEvent.click(screen.getByRole('button', { name: /^Filter/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Filters' });

    // Switch to With descriptions
    await userEvent.click(within(dialog).getByRole('button', { name: 'With descriptions' }));
    expect(await screen.findByText('Bring warm coat')).toBeVisible();
    expect(screen.getByText('Q1 milestones')).toBeVisible();

    // Filter by Area -> Health
    await userEvent.click(within(dialog).getByRole('button', { name: /^Area/ }));
    await userEvent.click(await screen.findByRole('menuitemradio', { name: 'Health' }));
    await waitFor(() => expect(screen.queryByText('Roadmap')).toBeNull());
    expect(screen.getByText('Packing')).toBeVisible();
  });
});
