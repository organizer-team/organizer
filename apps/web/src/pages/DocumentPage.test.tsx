import { BlockNoteEditor } from '@blocknote/core';
import { BLOCKNOTE_FRAGMENT, schema } from '@organizer/editor/schema';
import type { DocumentMeta, RevisionSummary } from '@organizer/shared';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StreamMessage } from '@organizer/shared';
import { AppProviders } from '../App.tsx';
import { getAppStatus, resetAppStatus } from '../lib/status.ts';
import { useLiveUpdates, type LiveHandlers } from '../live/live.ts';
import { fakeCollabConnector } from '../collab/fake-provider.ts';
import { IMAGES_LATER, slashItemTitles } from '../components/document/DocumentEditor.tsx';
import { OTHERS_EDITING } from '../components/document/HistoryPanel.tsx';
import { fakeApi, personalSpace, sampleMe, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { mockMatchMedia } from '../test-media.ts';
import { API, server, testApi } from '../test/msw.ts';
import { fullTask, project, taskEntry, uuid } from '../test/para-fixtures.ts';
import { SendToProvider } from '../components/SendToProvider.tsx';
import { DocumentBreadcrumb, DocumentPage, DocumentStatus, SAVE_WAIT_MS } from './DocumentPage.tsx';
import { AppShell } from '../components/AppShell.tsx';

const S = personalSpace.id;
const VIEWER_SPACE = sampleSpaces[2]!.id; // Book club: viewer
const DOC = uuid(8001);
const ts = '2026-12-01T10:00:00.000Z';

function sampleDoc(over: Partial<DocumentMeta> = {}): DocumentMeta {
  return {
    id: DOC,
    spaceId: S,
    version: 3,
    createdAt: ts,
    updatedAt: ts,
    createdBy: sampleMe.id,
    updatedBy: sampleMe.id,
    archivedAt: null,
    archivedBy: null,
    home: 'resources',
    folderId: null,
    title: 'Trip notes',
    description: '',
    position: 'a0',
    ...over,
  };
}

const rev = (version: number, over: Partial<RevisionSummary> = {}): RevisionSummary => ({
  version,
  authorIds: [sampleMe.id],
  changedFields: ['content'],
  createdAt: `2026-12-0${Math.min(version, 9)}T10:00:00.000Z`,
  kind: 'checkpoint',
  entityKind: 'document',
  ...over,
});

interface Call {
  method: string;
  path: string;
  body: unknown;
}

function docServer(
  initial: DocumentMeta | null,
  opts: {
    status?: number;
    resolve?: string;
    conflict?: DocumentMeta;
    pages?: { items: RevisionSummary[]; nextCursor: string | null }[];
  } = {},
) {
  let doc = initial;
  const calls: Call[] = [];
  server.use(
    http.get(`${API}/api/documents/:id`, () =>
      doc
        ? HttpResponse.json(doc)
        : HttpResponse.json({ error: 'not_found' }, { status: opts.status ?? 404 }),
    ),
    http.get(`${API}/api/documents/:id/links`, () =>
      HttpResponse.json({ home: { type: 'resources', folderPath: [] }, projects: [], areas: [] }),
    ),
    http.patch(`${API}/api/documents/:id`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      calls.push({ method: 'PATCH', path: new URL(request.url).pathname, body });
      if (opts.conflict) {
        doc = opts.conflict;
        return HttpResponse.json(
          { error: 'conflict', current: opts.conflict, conflictingFields: ['title'] },
          { status: 409 },
        );
      }
      doc = { ...doc!, title: body.title as string, version: doc!.version + 1 };
      return HttpResponse.json(doc);
    }),
    http.post(`${API}/api/items/resolve`, () =>
      HttpResponse.json({
        items: [
          opts.resolve === 'trashed'
            ? { id: DOC, status: 'trashed', type: 'document', title: 'Trip notes', spaceId: S }
            : { id: DOC, status: opts.resolve ?? 'purged' },
        ],
      }),
    ),
    http.get(`${API}/api/spaces/:id/members`, ({ request }) =>
      new URL(request.url).searchParams.get('former') === 'true'
        ? HttpResponse.json({
            members: [
              {
                userId: uuid(78),
                name: 'Old Friend',
                email: null,
                avatarUrl: null,
                leftAt: ts,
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
    http.get(`${API}/api/documents/:id/revisions`, ({ request }) => {
      const cursor = new URL(request.url).searchParams.get('cursor');
      calls.push({ method: 'GET', path: `revisions?cursor=${cursor ?? ''}`, body: null });
      const pages = opts.pages ?? [
        {
          items: [
            rev(4, { manual: true, authorIds: [uuid(77)] }),
            rev(3, { kind: 'edit', changedFields: ['title'], authorIds: [uuid(78)] }),
            rev(2, { authorIds: [uuid(99)] }),
          ],
          nextCursor: 'c1',
        },
        { items: [rev(1, { kind: 'edit', changedFields: [] })], nextCursor: null },
      ];
      return HttpResponse.json(cursor ? pages[1] : pages[0]);
    }),
    http.get(`${API}/api/documents/:id/revisions/:version/content`, ({ params }) =>
      HttpResponse.json({
        version: Number(params.version),
        content: [
          {
            id: 'b1',
            type: 'paragraph',
            props: {},
            content: [{ type: 'text', text: `Old text ${String(params.version)}`, styles: {} }],
            children: [],
          },
        ],
      }),
    ),
  );
  return { calls };
}

function Live() {
  useLiveUpdates();
  return null;
}

function renderPage(
  spaceId = S,
  opts: { open?: boolean; scope?: 'read-write' | 'readonly'; shell?: boolean } = {},
) {
  const live: { h: LiveHandlers | null } = { h: null };
  const liveConnector = (h: LiveHandlers) => {
    live.h = h;
    return () => undefined;
  };
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces });
  const { connector, providers } = fakeCollabConnector({
    onCreate: (p) => {
      if (opts.open !== false) void p.open(opts.scope ?? 'read-write');
    },
  });
  const router = createMemoryRouter(
    [
      {
        path: '/s/:spaceId/documents/:id',
        element: opts.shell ? (
          <AppShell spaceId={spaceId} layout="narrow">
            <DocumentPage />
          </AppShell>
        ) : (
          <SendToProvider spaceId={spaceId} canEdit>
            <DocumentPage />
          </SendToProvider>
        ),
      },
      { path: '*', element: <p>elsewhere</p> },
    ],
    {
      initialEntries: [
        {
          pathname: `/s/${spaceId}/documents/${DOC}`,
          state: { from: { path: `/s/${spaceId}/projects/p1`, label: 'Holiday' } },
        },
      ],
    },
  );
  render(
    <AppProviders
      api={api}
      queryClient={seededQueryClient()}
      collab={connector}
      live={liveConnector}
    >
      <Live />
      <RouterProvider router={router} />
    </AppProviders>,
  );
  const push = (m: StreamMessage) => act(() => live.h?.onMessage(m));
  return { router, providers, provider: () => providers.at(-1)!, push };
}

const title = () => screen.findByLabelText('Title');
const editable = () =>
  screen
    .getByTestId('document-editor')
    .querySelector('[contenteditable]')
    ?.getAttribute('contenteditable');

beforeEach(() => mockMatchMedia());

describe('DocumentPage', () => {
  it('loads: title, breadcrumb back to where it was opened, connected editor', async () => {
    docServer(sampleDoc());
    renderPage();
    expect(screen.getByText('Loading')).toBeInTheDocument();
    expect(await title()).toHaveValue('Trip notes');
    expect(screen.getByRole('link', { name: 'Holiday' })).toHaveAttribute(
      'href',
      `/s/${S}/projects/p1`,
    );
    expect(await screen.findByRole('status', { name: 'Connection: Connected' })).toBeVisible();
    await waitFor(() => expect(editable()).toBe('true'));
  });

  it('top bar: breadcrumb opened-from page / title, History and actions', async () => {
    docServer(sampleDoc());
    renderPage();
    expect(await title()).toHaveValue('Trip notes');
    const crumbs = screen.getByRole('navigation', { name: 'Breadcrumb' });
    const links = within(crumbs).getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', `/s/${S}/projects/p1`);
    expect(within(crumbs).getByText('Trip notes')).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'History' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Actions for Trip notes' })).toBeVisible();
  });

  it('breadcrumb from Resources: Resources / folders / title, every segment a link', async () => {
    const api = testApi({ getMe: fakeApi().getMe, getSpaces: fakeApi().getSpaces });
    const router = createMemoryRouter([
      {
        path: '*',
        element: (
          <DocumentBreadcrumb
            spaceId={S}
            title=""
            from={{ path: `/s/${S}/resources`, label: 'Resources' }}
            home={{ type: 'resources', folderPath: [{ id: uuid(7001), title: 'Travel' }] }}
          />
        ),
      },
    ]);
    render(
      <AppProviders api={api} queryClient={seededQueryClient()}>
        <RouterProvider router={router} />
      </AppProviders>,
    );
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Resources' })).toHaveAttribute(
      'href',
      `/s/${S}/resources`,
    );
    expect(within(crumbs).getByRole('link', { name: 'Travel' })).toHaveAttribute(
      'href',
      `/s/${S}/resources/f/${uuid(7001)}`,
    );
    expect(within(crumbs).getByText('Untitled')).toHaveAttribute('aria-current', 'page');
  });

  it.each(['row', 'topBar'] as const)(
    'breadcrumb (%s) preserves source path and truncates only the long document title',
    async (variant) => {
      const api = testApi({ getMe: fakeApi().getMe, getSpaces: fakeApi().getSpaces });
      const longTitle =
        'A very long document title that should truncate with an ellipsis without hiding the source path';
      const router = createMemoryRouter([
        {
          path: '*',
          element: (
            <DocumentBreadcrumb
              spaceId={S}
              title={longTitle}
              from={{ path: `/s/${S}/resources`, label: 'Resources' }}
              home={{ type: 'resources', folderPath: [] }}
              variant={variant}
            />
          ),
        },
      ]);
      render(
        <AppProviders api={api} queryClient={seededQueryClient()}>
          <RouterProvider router={router} />
        </AppProviders>,
      );
      const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' });
      const sourceLink = within(crumbs).getByRole('link', { name: 'Resources' });
      expect(sourceLink.closest('li')).toHaveClass('shrink-0');
      const current = within(crumbs).getByText(longTitle);
      expect(current).toHaveAttribute('aria-current', 'page');
      expect(current).toHaveClass('min-w-0', 'flex-1', 'truncate');
    },
  );

  it('document title renders as a wrapping seamless textarea', async () => {
    docServer(sampleDoc({ title: 'A long title that wraps across lines' }));
    renderPage();
    const t = await title();
    expect(t.tagName).toBe('TEXTAREA');
    expect(t).toHaveClass('border-0', 'bg-transparent', 'outline-none', 'shadow-none');
  });

  it.each([
    ['purged', 'This item no longer exists'],
    ['no_access', 'You don’t have access to this item'],
    ['trashed', 'This item is in the trash'],
  ])('not found (%s): the ON-05 text', async (resolve, text) => {
    docServer(null, { resolve });
    renderPage();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to my spaces' })).toBeInTheDocument();
    // ON-05 c3: editors and owners also get "Open in trash"
    if (resolve === 'trashed')
      expect(await screen.findByRole('link', { name: 'Open in trash' })).toHaveAttribute(
        'href',
        `/s/${S}/trash`,
      );
    else expect(screen.queryByRole('link', { name: 'Open in trash' })).toBeNull();
  });

  it('a load error offers Retry', async () => {
    docServer(null, { status: 500 });
    renderPage();
    expect(await screen.findByText('Couldn’t open this document')).toBeVisible();
  });

  it('archived: the notice and a read-only editor', async () => {
    docServer(sampleDoc({ archivedAt: ts, archivedBy: sampleMe.id }));
    renderPage();
    expect(await screen.findByText('This document is archived and read only.')).toBeVisible();
    await waitFor(() => expect(editable()).toBe('false'));
    expect(await title()).toHaveAttribute('readonly');
  });

  it('title: saved on blur with the base version; Enter saves; Esc reverts', async () => {
    const { calls } = docServer(sampleDoc());
    renderPage();
    const t = await title();
    await userEvent.clear(t);
    await userEvent.type(t, 'Trip plan');
    await userEvent.tab();
    await waitFor(() =>
      expect(calls[0]).toEqual({
        method: 'PATCH',
        path: `/api/documents/${DOC}`,
        body: { baseVersion: 3, title: 'Trip plan' },
      }),
    );
    await userEvent.clear(t);
    await userEvent.type(t, 'Trip{Enter}');
    await waitFor(() => expect(calls[1]?.body).toEqual({ baseVersion: 4, title: 'Trip' }));
    await userEvent.type(t, ' oops{Escape}');
    expect(t).toHaveValue('Trip');
    expect(calls.filter((c) => c.method === 'PATCH')).toHaveLength(2);
  });

  it('save indicator: Saving… while the editor has unconfirmed changes, then Saved', async () => {
    docServer(sampleDoc());
    const { provider } = renderPage();
    await screen.findByRole('status', { name: 'Connection: Connected' });
    // saved: only the green dot shows; the word is for screen readers and the tooltip
    expect(await screen.findByText('Saved')).toHaveClass('sr-only');
    expect(screen.getByTestId('document-status')).toHaveAttribute('title', 'Connected · Saved');
    act(() => provider().unsynced(2));
    expect(screen.getByText('Saving…')).not.toHaveClass('sr-only');
    expect(screen.getByTestId('document-status')).toHaveAttribute('data-tone', 'busy');
    act(() => provider().unsynced(0));
    expect(screen.getByText('Saved')).toHaveClass('sr-only');
    expect(screen.getByTestId('document-status')).toHaveAttribute('data-tone', 'ok');
  });

  describe('compact status (2026-12-30)', () => {
    const status = () => screen.getByTestId('document-status');
    const dot = () => screen.getByTestId('document-status-dot');

    it('connected and saved: a green dot, no visible words', () => {
      render(<DocumentStatus status="connected" save={{ saving: false, ready: true }} />);
      expect(status()).toHaveAttribute('data-tone', 'ok');
      expect(dot()).toHaveClass('bg-success');
      expect(status()).toHaveAttribute('title', 'Connected · Saved');
      expect(screen.getByRole('status', { name: 'Connection: Connected' })).toBeInTheDocument();
      expect(screen.getByText('Connected')).toHaveClass('sr-only');
      expect(screen.getByText('Saved')).toHaveClass('sr-only');
    });

    it('saving: an amber dot and "Saving…" shown', () => {
      render(<DocumentStatus status="connected" save={{ saving: true, ready: true }} />);
      expect(status()).toHaveAttribute('data-tone', 'busy');
      expect(dot()).toHaveClass('bg-accent');
      expect(status()).toHaveAttribute('title', 'Connected · Saving…');
      expect(screen.getByText('Saving…')).not.toHaveClass('sr-only');
    });

    it('offline: a grey dot and "Offline" shown, the kept-changes note for screen readers', () => {
      render(<DocumentStatus status="offline" save={{ saving: false, ready: true }} />);
      expect(status()).toHaveAttribute('data-tone', 'offline');
      expect(dot()).toHaveClass('bg-muted');
      const s = screen.getByRole('status', { name: 'Connection: Offline' });
      expect(s).toHaveTextContent(/^Offline/);
      expect(within(s).getByText(/changes are kept/)).toHaveClass('sr-only');
    });

    it('viewer: the connection only', () => {
      render(<DocumentStatus status="connected" />);
      expect(status()).toHaveAttribute('title', 'Connected');
      expect(screen.queryByTestId('document-save-state')).toBeNull();
    });
  });

  it('header row: the link chips ("+ Link" last) beside the status and actions; the page icon', async () => {
    docServer(sampleDoc());
    renderPage();
    expect(await title()).toHaveValue('Trip notes');
    const row = screen.getByTestId('page-header');
    const links = within(row).getByTestId('document-links');
    expect(within(links).getByRole('button', { name: 'Add link' })).toBeVisible();
    expect(within(row).getByTestId('document-status')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'History' })).toBeInTheDocument();
    expect(within(row).getByRole('navigation', { name: 'Breadcrumb' })).toBeInTheDocument();
    // one generic page icon next to the title, hidden from screen readers
    const icon = screen.getByTestId('document-icon');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
    expect(icon.parentElement).toContainElement(screen.getByLabelText('Title'));
  });

  it('below 600 px the breadcrumb, status dot, and overflow menu are in the top bar without an extra row below', async () => {
    mockMatchMedia({ width: 390 });
    docServer(sampleDoc());
    renderPage(S, { shell: true });
    expect(await title()).toHaveValue('Trip notes');
    const slot = screen.getByTestId('top-bar-slot');
    const crumbs = await within(slot).findByRole('navigation', { name: 'Breadcrumb' });
    expect(within(crumbs).getByRole('link', { name: 'Holiday' })).toHaveAttribute(
      'href',
      `/s/${S}/projects/p1`,
    );
    expect(within(crumbs).getByText('Trip notes')).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByText('organizer')).toBeNull();
    expect(screen.getAllByRole('navigation', { name: 'Breadcrumb' })).toHaveLength(1);
    // status dot and overflow menu are in the top bar, not in page-header below
    expect(within(slot).getByTestId('document-status')).toBeInTheDocument();
    expect(
      within(slot).getByRole('button', { name: 'Actions for Trip notes' }),
    ).toBeInTheDocument();
    const pageHeader = screen.getByTestId('page-header');
    expect(within(pageHeader).queryByTestId('document-status')).toBeNull();
    expect(within(pageHeader).queryByRole('button', { name: 'Actions for Trip notes' })).toBeNull();
    // the chips stay in the page's header row
    expect(within(pageHeader).getByRole('button', { name: 'Add link' })).toBeVisible();
  });

  it('below 600 px a textual connection or save status temporarily replaces the breadcrumb in the top bar', async () => {
    mockMatchMedia({ width: 390 });
    docServer(sampleDoc());
    const { provider } = renderPage(S, { shell: true });
    expect(await title()).toHaveValue('Trip notes');
    const slot = screen.getByTestId('top-bar-slot');
    await within(slot).findByRole('navigation', { name: 'Breadcrumb' });

    // Saving… replaces breadcrumb
    act(() => provider().unsynced(1));
    expect(within(slot).getByText('Saving…')).toBeVisible();
    expect(within(slot).queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
    expect(
      within(slot).getByRole('button', { name: 'Actions for Trip notes' }),
    ).toBeInTheDocument();

    // Reconnecting… replaces breadcrumb
    act(() => {
      provider().unsynced(0);
      provider().drop();
    });
    expect(within(slot).getByText('Reconnecting…')).toBeVisible();
    expect(within(slot).queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();

    // Connected & saved restores breadcrumb
    await act(async () => {
      await provider().open();
    });
    expect(await within(slot).findByRole('navigation', { name: 'Breadcrumb' })).toBeInTheDocument();
    expect(within(slot).getByTestId('document-status')).toBeInTheDocument();
  });

  it('600 px and wider (narrow shell): the breadcrumb stays in the page, the app name in the bar', async () => {
    mockMatchMedia({ width: 700 });
    docServer(sampleDoc());
    renderPage(S, { shell: true });
    expect(await title()).toHaveValue('Trip notes');
    expect(screen.getByText('organizer')).toBeInTheDocument();
    expect(
      within(screen.getByTestId('page-header')).getByRole('navigation', { name: 'Breadcrumb' }),
    ).toBeInTheDocument();
  });

  it('leave confirmation (DC-07): unsent edits ask before leaving and register beforeunload', async () => {
    docServer(sampleDoc());
    const { provider, router } = renderPage();
    await screen.findByRole('status', { name: 'Connection: Connected' });
    const unload = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    // synced: no prompt, no beforeunload
    expect(unload()).toBe(false);
    act(() => provider().unsynced(1));
    expect(unload()).toBe(true);
    await act(() => router.navigate('/elsewhere'));
    const dialog = await screen.findByRole('dialog', {
      name: 'You have unsent changes. Leave anyway?',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(router.state.location.pathname).toBe(`/s/${S}/documents/${DOC}`);
    await act(() => router.navigate('/elsewhere'));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Leave' }),
    );
    expect(await screen.findByText('elsewhere')).toBeVisible();
    expect(unload()).toBe(false);
  });

  it('leave confirmation: nothing asked once everything is synced', async () => {
    docServer(sampleDoc());
    const { provider, router } = renderPage();
    await screen.findByRole('status', { name: 'Connection: Connected' });
    act(() => provider().unsynced(2));
    act(() => provider().unsynced(0));
    await act(() => router.navigate('/elsewhere'));
    expect(await screen.findByText('elsewhere')).toBeVisible();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('title: a 409 shows the fresh title and the conflict toast', async () => {
    docServer(sampleDoc(), {
      conflict: sampleDoc({ title: 'Their title', version: 4, updatedBy: uuid(77) }),
    });
    renderPage();
    const t = await title();
    await userEvent.type(t, '!{Enter}');
    expect(
      await screen.findByText('Updated by Sam Lee — your change was not applied'),
    ).toBeVisible();
    await waitFor(() => expect(t).toHaveValue('Their title'));
  });

  it('connection indicator: Connecting → Connected → Reconnecting', async () => {
    docServer(sampleDoc());
    const { provider } = renderPage(S, { open: false });
    expect(await screen.findByRole('status', { name: 'Connection: Connecting…' })).toBeVisible();
    await act(() => provider().open());
    expect(screen.getByRole('status', { name: 'Connection: Connected' })).toBeVisible();
    act(() => provider().drop());
    expect(screen.getByRole('status', { name: 'Connection: Reconnecting…' })).toBeVisible();
  });

  it('access revoked: the connection closed and refused → the no-access screen', async () => {
    docServer(sampleDoc(), { resolve: 'no_access' });
    const { provider } = renderPage();
    await screen.findByRole('status', { name: 'Connection: Connected' });
    act(() => provider().close(4403, 'access_revoked'));
    act(() => provider().reject('forbidden'));
    expect(await screen.findByText('You don’t have access to this item')).toBeVisible();
  });

  it('trashed while open: the connection refused → the in-trash text', async () => {
    docServer(sampleDoc(), { resolve: 'trashed' });
    const { provider } = renderPage();
    await screen.findByRole('status', { name: 'Connection: Connected' });
    act(() => provider().close(4403, 'access_revoked'));
    act(() => provider().reject('forbidden'));
    expect(await screen.findByText('This item is in the trash')).toBeVisible();
  });

  it('missing token: the sign-in flow (session expired), not the no-access screen', async () => {
    resetAppStatus();
    docServer(sampleDoc());
    const { provider, providers } = renderPage(S, { open: false });
    await waitFor(() => expect(providers.length).toBeGreaterThan(0));
    act(() => provider().reject('missing_token'));
    await waitFor(() => expect(getAppStatus().sessionExpired).toBe(true));
    expect(screen.queryByText('You don’t have access to this item')).toBeNull();
    resetAppStatus();
  });

  it('archived through a folder while open: reconnects and becomes read only', async () => {
    docServer(sampleDoc());
    const { provider, push } = renderPage();
    await waitFor(() => expect(editable()).toBe('true'));
    const first = provider();
    const before = first.connects;
    push({ type: 'folder.archived', id: uuid(42), spaceId: S, version: 2 });
    expect(first.connects).toBe(before + 1);
    await act(() => first.open('readonly'));
    await waitFor(() => expect(editable()).toBe('false'));
    // another space's folder: nothing
    push({ type: 'folder.unarchived', id: uuid(43), spaceId: uuid(999), version: 3 });
    expect(first.connects).toBe(before + 1);
  });

  it('viewer: View only, read-only editor without side handle, no Save version', async () => {
    docServer(sampleDoc({ spaceId: VIEWER_SPACE }));
    renderPage(VIEWER_SPACE, { scope: 'readonly' });
    expect(await screen.findByText('View only')).toBeVisible();
    await waitFor(() => expect(editable()).toBe('false'));
    expect(screen.getByTestId('document-editor')).toHaveAttribute('data-readonly', 'true');
    expect(document.querySelector('.bn-side-menu')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Document text' })).toBeInTheDocument();
    expect(await title()).toHaveAttribute('readonly');
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Trip notes' }));
    expect(await screen.findByRole('menuitem', { name: 'Version history' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Save version' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).toBeNull();
  });

  it('the editable text has an accessible name (a combobox for the slash menu)', async () => {
    docServer(sampleDoc());
    renderPage();
    await waitFor(() => expect(editable()).toBe('true'));
    const text = screen.getByRole('combobox', { name: 'Document text' });
    expect(text).toHaveAttribute('aria-expanded', 'false');
  });

  it('a pasted image is refused with "Images are coming later" and inserts nothing', async () => {
    docServer(sampleDoc());
    const { providers } = renderPage();
    await waitFor(() => expect(editable()).toBe('true'));
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const target = screen.getByTestId('document-editor').querySelector('[contenteditable]')!;
    fireEvent.paste(target, {
      clipboardData: { files: [file], items: [{ kind: 'file', type: 'image/png' }], types: [] },
    });
    expect(await screen.findByText(IMAGES_LATER)).toBeVisible();
    const fragment = providers[0]!.config.document.getXmlFragment(BLOCKNOTE_FRAGMENT);
    expect(fragment.toString()).not.toContain('image');
    fireEvent.drop(target, {
      dataTransfer: { files: [file], items: [{ kind: 'file', type: 'image/png' }], types: [] },
    });
    expect(screen.getAllByText(IMAGES_LATER).length).toBeGreaterThan(0);
  });

  it('rich text with an image rendition (text/html present) is pasted, not refused', async () => {
    docServer(sampleDoc());
    renderPage();
    await waitFor(() => expect(editable()).toBe('true'));
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    const target = screen.getByTestId('document-editor').querySelector('[contenteditable]')!;
    // jsdom has no ClipboardEvent (ProseMirror builds one when it pastes the HTML)
    vi.stubGlobal(
      'ClipboardEvent',
      class extends Event {
        clipboardData = null;
      },
    );
    fireEvent.paste(target, {
      clipboardData: {
        files: [file],
        items: [{ kind: 'file', type: 'image/png' }],
        types: ['text/html', 'Files'],
        getData: (t: string) => (t === 'text/html' ? '<p>Copied</p>' : ''),
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(IMAGES_LATER)).toBeNull();
    vi.unstubAllGlobals();
  });

  it('the slash menu offers exactly the block set', () => {
    const editor = BlockNoteEditor.create({ schema });
    expect(slashItemTitles(editor as unknown as Parameters<typeof slashItemTitles>[0])).toEqual([
      'Paragraph',
      'Heading 1',
      'Heading 2',
      'Heading 3',
      'Bullet List',
      'Numbered List',
      'Check List',
      'Quote',
      'Code Block',
      'Table',
      'Divider',
    ]);
  });

  describe('version history', () => {
    const openHistory = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Actions for Trip notes' }));
      await userEvent.click(await screen.findByRole('menuitem', { name: 'Version history' }));
      return screen.findByRole('complementary', { name: 'Version history' });
    };

    it('lists revisions newest first with contributors, the manual mark and Load more', async () => {
      const { calls } = docServer(sampleDoc());
      renderPage();
      const panel = await openHistory();
      const rows = await within(panel).findAllByRole('button', { name: /2026/ });
      expect(rows).toHaveLength(3);
      expect(rows[0]).toHaveTextContent('manual');
      expect(rows[0]).toHaveTextContent('Saved manually');
      expect(rows[0]).toHaveTextContent('Sam Lee');
      expect(rows[1]).toHaveTextContent('Title');
      expect(rows[1]).toHaveTextContent('Old Friend');
      expect(rows[2]).toHaveTextContent('Auto-saved');
      expect(rows[2]).toHaveTextContent('Deleted user');
      await userEvent.click(within(panel).getByRole('button', { name: 'Load more' }));
      await waitFor(() =>
        expect(within(panel).getAllByRole('button', { name: /2026/ })).toHaveLength(4),
      );
      expect(calls.map((c) => c.path)).toContain('revisions?cursor=c1');
    });

    it('lists every kind (one numbering); another kind restores as it, confirmed (P13History)', async () => {
      const restores: { path: string; body: unknown }[] = [];
      docServer(sampleDoc(), {
        pages: [
          {
            items: [
              rev(5, { kind: 'edit', changedFields: ['kind'], entityKind: 'document' }),
              rev(4, { kind: 'edit', changedFields: ['dueDate'], entityKind: 'task' }),
            ],
            nextCursor: null,
          },
        ],
      });
      server.use(
        http.post(`${API}/api/documents/:id/revisions/:version/restore`, async ({ request }) => {
          restores.push({ path: new URL(request.url).pathname, body: await request.json() });
          return HttpResponse.json({
            ...fullTask(taskEntry(1, { id: sampleDoc().id, home: 'inbox' })),
            movedToInbox: true,
          });
        }),
      );
      renderPage();
      const panel = await openHistory();
      expect(await within(panel).findByText('Version 5 · Document')).toBeVisible();
      expect(within(panel).getByText(/^Type: Task → Document/)).toBeVisible();
      // a document version opens the preview; the task version is not a preview row
      expect(within(panel).getAllByRole('button', { name: /Version 5/ })).toHaveLength(1);
      expect(within(panel).queryByRole('button', { name: /^Version 4/ })).toBeNull();
      expect(within(panel).getByText(/^Due date changed/)).toBeVisible();
      await userEvent.click(
        within(panel).getByRole('button', { name: /^Restore as task, version / }),
      );
      const ask = await screen.findByRole('dialog', { name: 'Restore as task?' });
      expect(ask).toHaveTextContent('Restores as task and moves it to the Inbox');
      await userEvent.click(within(ask).getByRole('button', { name: 'Restore' }));
      await waitFor(() =>
        expect(restores).toEqual([
          {
            path: `/api/documents/${sampleDoc().id}/revisions/4/restore`,
            body: { baseVersion: sampleDoc().version },
          },
        ]),
      );
      expect(await screen.findByText('Restored as task in the Inbox')).toBeVisible();
    });

    it('preview: the version read only with Back to current; restore when alone', async () => {
      docServer(sampleDoc());
      const { provider } = renderPage();
      const panel = await openHistory();
      provider().autoReply = (r) =>
        r.type === 'restore'
          ? { type: 'restore_done', version: 5 }
          : { type: 'checkpoint_done', version: 4, created: true };
      const rows = await within(panel).findAllByRole('button', { name: /2026/ });
      await userEvent.click(rows[2]!);
      const preview = await screen.findByRole('region', { name: 'Version preview' });
      expect(await within(preview).findByText('Old text 2')).toBeInTheDocument();
      const restore = within(preview).getByRole('button', { name: 'Restore this version' });
      expect(restore).toBeEnabled();
      await userEvent.click(restore);
      // the confirmation first; Cancel sends nothing
      const ask = await screen.findByRole('dialog', { name: 'Restore this version?' });
      expect(within(ask).getByText('The current text is kept as a version.')).toBeVisible();
      await userEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
      expect(provider().sent).toEqual([]);
      await userEvent.click(within(preview).getByRole('button', { name: 'Restore this version' }));
      await userEvent.click(
        within(await screen.findByRole('dialog', { name: 'Restore this version?' })).getByRole(
          'button',
          { name: 'Restore' },
        ),
      );
      expect(await screen.findByText('Version restored')).toBeVisible();
      expect(provider().sent).toEqual([{ type: 'restore', version: 2 }]);
      // back to the editor
      await waitFor(() =>
        expect(screen.queryByRole('region', { name: 'Version preview' })).toBeNull(),
      );
    });

    it('restore is disabled while someone else is in the document', async () => {
      docServer(sampleDoc());
      const { provider } = renderPage();
      const panel = await openHistory();
      act(() => provider().addPeer(42, { id: uuid(77), name: 'Sam Lee' }));
      expect(await screen.findByRole('list', { name: 'People in this document' })).toBeVisible();
      const rows = await within(panel).findAllByRole('button', { name: /2026/ });
      await userEvent.click(rows[1]!);
      const preview = await screen.findByRole('region', { name: 'Version preview' });
      expect(within(preview).getByRole('button', { name: 'Restore this version' })).toBeDisabled();
      expect(within(preview).getByText(OTHERS_EDITING)).toBeVisible();
      await userEvent.click(within(preview).getByRole('button', { name: 'Back to current' }));
      expect(screen.queryByRole('region', { name: 'Version preview' })).toBeNull();
    });

    it('a viewer can preview but not restore', async () => {
      docServer(sampleDoc({ spaceId: VIEWER_SPACE }));
      renderPage(VIEWER_SPACE, { scope: 'readonly' });
      const panel = await openHistory();
      const rows = await within(panel).findAllByRole('button', { name: /2026/ });
      await userEvent.click(rows[0]!);
      const preview = await screen.findByRole('region', { name: 'Version preview' });
      expect(within(preview).queryByRole('button', { name: 'Restore this version' })).toBeNull();
    });
  });

  it.each([
    [true, 'Version saved'],
    [false, 'No changes since the last version'],
  ])('Save version (created %s): %s', async (created, toast) => {
    docServer(sampleDoc());
    const { provider } = renderPage();
    await screen.findByRole('status', { name: 'Connection: Connected' });
    provider().autoReply = () => ({ type: 'checkpoint_done', version: 4, created });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for Trip notes' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Save version' }));
    expect(await screen.findByText(toast)).toBeVisible();
    expect(provider().sent).toEqual([{ type: 'checkpoint' }]);
  });

  it('Delete goes back with Undo', async () => {
    const restored: string[] = [];
    docServer(sampleDoc());
    server.use(
      http.delete(`${API}/api/documents/:id`, () => new HttpResponse(null, { status: 204 })),
      http.post(`${API}/api/documents/:id/restore`, ({ params }) => {
        restored.push(String(params.id));
        return HttpResponse.json(sampleDoc());
      }),
    );
    const { router } = renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Actions for Trip notes' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    expect(await screen.findByText('Document moved to Trash')).toBeVisible();
    expect(router.state.location.pathname).toBe(`/s/${S}/projects/p1`);
    await userEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(restored).toEqual([DOC]));
  });
});

describe('DocumentPage type change in place (CC-05 c3, decision 4)', () => {
  it('a live entity.kind_changed switches the page to the item’s Inbox panel, same URL', async () => {
    docServer(sampleDoc());
    const task = fullTask(taskEntry(1, { id: sampleDoc().id, title: 'Now a task', home: 'inbox' }));
    server.use(
      http.get(`${API}/api/spaces/:id/inbox`, () =>
        HttpResponse.json({ items: [{ ...task, type: 'task', links: [] }], nextCursor: null }),
      ),
      http.get(`${API}/api/tasks/:id`, () => HttpResponse.json(task)),
      http.get(`${API}/api/tasks/:id/links`, () =>
        HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
      ),
      http.get(`${API}/api/tasks/:id/completions`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
    );
    const { router, push } = renderPage();
    await title();
    push({
      type: 'entity.kind_changed',
      id: sampleDoc().id,
      spaceId: S,
      kind: 'task',
      version: sampleDoc().version + 1,
    });
    expect(screen.getByTestId('document-editor')).toBeVisible();
    expect(router.state.location.pathname).toBe(`/s/${S}/documents/${sampleDoc().id}`);
  });

  /** The document becomes a task: the Inbox lists it so, its panel loads. */
  function taskAfterChange() {
    const task = fullTask(taskEntry(1, { id: sampleDoc().id, title: 'Now a task', home: 'inbox' }));
    const posts: string[] = [];
    server.use(
      http.get(`${API}/api/spaces/:id/inbox`, () =>
        HttpResponse.json({ items: [{ ...task, type: 'task', links: [] }], nextCursor: null }),
      ),
      http.get(`${API}/api/tasks/:id`, () => HttpResponse.json(task)),
      http.get(`${API}/api/tasks/:id/links`, () =>
        HttpResponse.json({ home: { type: 'inbox', folderPath: [] }, projects: [], areas: [] }),
      ),
      http.get(`${API}/api/tasks/:id/completions`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
      http.post(`${API}/api/items/:id/kind`, ({ request }) => {
        posts.push(new URL(request.url).pathname);
        return HttpResponse.json({
          item: task,
          previousKind: 'document',
          carried: [],
          warnings: [],
        });
      }),
    );
    return posts;
  }

  it('a live type change keeps the document editor open and editable', async () => {
    docServer(sampleDoc());
    taskAfterChange();
    const { push, provider } = renderPage();
    await title();
    push({
      type: 'entity.kind_changed',
      id: sampleDoc().id,
      spaceId: S,
      kind: 'task',
      version: sampleDoc().version + 1,
    });
    // stays in the document editor so the user can keep editing the entity's block document
    expect(screen.queryByRole('tab', { name: 'Task' })).toBeNull();
    expect(provider().destroyed).toBe(false);
    expect(screen.getByTestId('document-editor')).not.toHaveAttribute('data-readonly');
  });

  it('Change type from the page waits until collab saved every edit, then posts', async () => {
    docServer(sampleDoc());
    const posts = taskAfterChange();
    const { provider } = renderPage();
    await title();
    act(() => provider().unsynced(1));
    await userEvent.click(screen.getByRole('button', { name: /^Actions for/ }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /Change type/ }));
    const sub = await screen.findByRole('menu', { name: 'Change type' });
    await userEvent.click(within(sub).getByRole('menuitem', { name: /^Task/ }));
    await new Promise((r) => setTimeout(r, 50));
    expect(posts).toEqual([]);
    // read only from the wait until the change settles
    expect(screen.getByTestId('document-editor')).toHaveAttribute('data-readonly', 'true');
    act(() => provider().unsynced(0));
    await waitFor(() => expect(posts).toEqual([`/api/items/${sampleDoc().id}/kind`]));
  });

  it('Change type is not sent when the edits are not saved in time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      docServer(sampleDoc());
      const posts = taskAfterChange();
      const { provider } = renderPage();
      await title();
      act(() => provider().unsynced(1));
      await userEvent.click(screen.getByRole('button', { name: /^Actions for/ }));
      await userEvent.click(await screen.findByRole('menuitem', { name: /Change type/ }));
      const sub = await screen.findByRole('menu', { name: 'Change type' });
      await userEvent.click(within(sub).getByRole('menuitem', { name: /^Task/ }));
      await act(() => vi.advanceTimersByTimeAsync(SAVE_WAIT_MS + 10));
      expect(
        await screen.findByText(
          'Couldn’t save your last edits, so the type was not changed. Try again',
        ),
      ).toBeVisible();
      expect(posts).toEqual([]);
      // writable again after the timeout
      await waitFor(() =>
        expect(screen.getByTestId('document-editor')).not.toHaveAttribute('data-readonly'),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('collab closes the session (4403): shows no-access screen', async () => {
    docServer(sampleDoc());
    server.use(
      http.post(`${API}/api/items/resolve`, () =>
        HttpResponse.json({
          items: [{ id: DOC, status: 'ok', type: 'task', title: 'Now a task', spaceId: S }],
        }),
      ),
    );
    const { provider } = renderPage();
    await title();
    act(() => provider().close(4403, 'access_revoked'));
    act(() => provider().reject('forbidden'));
    expect(await screen.findByText('You don’t have access to this item')).toBeVisible();
  });

  it('places linked Project/Area chips and + Link on a dedicated second header row', async () => {
    docServer(sampleDoc());
    renderPage();
    await title();
    const header = screen.getByTestId('page-header');
    const linksRow = screen.getByTestId('document-links');
    expect(header.className).toContain('flex-col');
    expect(linksRow.parentElement).toBe(header);
    expect(header.children[1]).toBe(linksRow);
  });

  it('Change type and Create project / area are hidden for a viewer', async () => {
    docServer(sampleDoc({ spaceId: VIEWER_SPACE }));
    renderPage(VIEWER_SPACE, { scope: 'readonly' });
    await screen.findByText('View only');
    const actions = screen.queryByRole('button', { name: /^Actions for/ });
    if (actions) {
      await userEvent.click(actions);
      await screen.findAllByRole('menuitem');
    }
    expect(screen.queryByRole('menuitem', { name: /Change type/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Create project/ })).toBeNull();
  });

  it('#38: uses underlying entityKind for links when opening a non-document entity via Open', async () => {
    const p1 = project(6101, { title: 'Alpha Project' });
    const p2 = project(6102, { title: 'Beta Project' });
    const posted: unknown[] = [];
    docServer(sampleDoc({ entityKind: 'task', home: 'tasks', title: 'Task doc' }));
    server.use(
      http.get(`${API}/api/tasks/${DOC}/links`, () =>
        HttpResponse.json({
          home: { type: 'tasks', folderPath: [] },
          projects: [
            {
              linkId: uuid(6201),
              position: 'a0',
              type: 'project',
              id: p1.id,
              title: p1.title,
              status: 'active',
              archived: false,
            },
          ],
          areas: [],
        }),
      ),
      http.get(`${API}/api/spaces/${S}/projects`, () =>
        HttpResponse.json({ items: [p1, p2], nextCursor: null }),
      ),
      http.get(`${API}/api/spaces/${S}/areas`, () =>
        HttpResponse.json({ items: [], nextCursor: null }),
      ),
      http.post(`${API}/api/links`, async ({ request }) => {
        const body = await request.json();
        posted.push(body);
        return HttpResponse.json(
          {
            id: uuid(6202),
            spaceId: S,
            from: { type: 'project', id: p2.id },
            to: { type: 'task', id: DOC },
            position: 'a0',
          },
          { status: 201 },
        );
      }),
    );
    renderPage();
    await title();
    expect(await screen.findByRole('link', { name: /Alpha Project/ })).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: /link/i }));
    const beta = await screen.findByText('Beta Project');
    await userEvent.click(beta);
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      from: { type: 'project', id: p2.id },
      to: { type: 'task', id: DOC },
    });
  });

  it('Stage 10 (#58, #60): Send to Resources uses doc.entityKind (task) and sets document.title', async () => {
    docServer(sampleDoc({ title: 'My Task', entityKind: 'task', home: 'tasks' }));
    const kindBodies: unknown[] = [];
    const sendBodies: unknown[] = [];
    server.use(
      http.get(`${API}/api/tasks/${DOC}/links`, () =>
        HttpResponse.json({
          home: { type: 'tasks', folderPath: [] },
          projects: [],
          areas: [],
        }),
      ),
      http.post(`${API}/api/items/kind-batch`, async ({ request }) => {
        kindBodies.push(await request.json());
        return HttpResponse.json({
          results: [
            {
              ok: true,
              previousKind: 'task',
              carried: [],
              warnings: [],
              item: {
                ...sampleDoc({
                  title: 'My Task',
                  entityKind: 'document',
                  home: 'inbox',
                  version: 4,
                }),
                type: 'document',
              },
            },
          ],
        });
      }),
      http.post(`${API}/api/items/send-batch`, async ({ request }) => {
        sendBodies.push(await request.json());
        return HttpResponse.json({
          results: [
            {
              ok: true,
              item: {
                ...sampleDoc({
                  title: 'My Task',
                  entityKind: 'document',
                  home: 'resources',
                  version: 5,
                }),
                type: 'document',
              },
            },
          ],
        });
      }),
    );

    renderPage();

    await title();
    expect(document.title).toBe('My Task — Organizer');

    await userEvent.click(screen.getByRole('button', { name: 'Actions for My Task' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Send to…' }));
    const dialog = await screen.findByRole('dialog', { name: /Send to/i });
    await userEvent.click(within(dialog).getByRole('menuitem', { name: /Resources/i }));

    await waitFor(() => expect(kindBodies).toHaveLength(1));
    expect(kindBodies[0]).toMatchObject({
      items: [{ id: DOC, kind: 'document', baseVersion: 3 }],
    });
    await waitFor(() => expect(sendBodies).toHaveLength(1));
    expect(sendBodies[0]).toMatchObject({
      items: [{ id: DOC, baseVersion: 4 }],
    });
  });
});
