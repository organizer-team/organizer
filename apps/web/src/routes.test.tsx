import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from './App.tsx';
import { RETURN_TO_KEY, saveReturnTo, takeReturnTo } from './auth/return-to.ts';
import type { Session } from './auth/session.tsx';
import { fakeApi, fakeSession, sampleSpaces, seededQueryClient } from './fixtures.ts';
import { LAST_SPACE_KEY } from './lib/last-space.ts';
import { resetAppStatus, setAppStatus } from './lib/status.ts';
import { routes } from './routes.tsx';
import { mockMatchMedia } from './test-media.ts';

function renderAt(path: string, session: Session = fakeSession(), api = fakeApi()) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <AppProviders api={api} session={session} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

afterEach(() => {
  vi.unstubAllGlobals();
  resetAppStatus();
});

describe('routes', () => {
  it('signed out: a protected deep link goes to /signin and is remembered', async () => {
    mockMatchMedia();
    const router = renderAt('/settings?x=1#h', fakeSession({ signedIn: false }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(takeReturnTo()).toBe('/settings?x=1#h');
    expect(screen.getByRole('heading', { name: 'organizer' })).toBeInTheDocument();
  });

  it('signed out: an invite link shows a sign-in prompt that remembers the link', async () => {
    mockMatchMedia();
    window.history.replaceState(null, '', '/invite/abc');
    const router = renderAt('/invite/abc', fakeSession({ signedIn: false }));
    expect(await screen.findByRole('heading', { name: 'You’ve been invited' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(takeReturnTo()).toBe('/invite/abc');
    window.history.replaceState(null, '', '/');
  });

  it.each(['/', '/invite/tok123', '/settings', '/spaces/deleted'])(
    '403 account_deleted on %s shows the deleted-account screen',
    async (path) => {
      mockMatchMedia();
      const { ApiError } = await import('@organizer/shared');
      const deleted = () =>
        Promise.reject(new ApiError(403, 'account_deleted', { error: 'account_deleted' }, null));
      const { QueryClient } = await import('@tanstack/react-query');
      const router = createMemoryRouter(routes, { initialEntries: [path] });
      render(
        <AppProviders
          api={fakeApi({ getMe: deleted, getSpaces: deleted })}
          session={fakeSession()}
          queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <RouterProvider router={router} />
        </AppProviders>,
      );
      // the screen may be re-mounted while the queries settle: wait until it stays
      await waitFor(() =>
        expect(
          screen.getByRole('heading', { name: 'Your Organizer account was deleted.' }),
        ).toBeInTheDocument(),
      );
    },
  );

  it('403 account_deleted from /api/me shows the deleted-account screen', async () => {
    mockMatchMedia();
    const { ApiError } = await import('@organizer/shared');
    const api = fakeApi({
      getMe: () =>
        Promise.reject(new ApiError(403, 'account_deleted', { error: 'account_deleted' }, null)),
    });
    renderAt(`/s/${sampleSpaces[1]!.id}/inbox`, fakeSession(), api);
    expect(
      await screen.findByRole('heading', { name: 'Your Organizer account was deleted.' }),
    ).toBeInTheDocument();
  });

  it('403 missing_email shows the missing-email screen (no Retry), Try another account, Sign out', async () => {
    mockMatchMedia();
    const { ApiError } = await import('@organizer/shared');
    const missing = () =>
      Promise.reject(new ApiError(403, 'missing_email', { error: 'missing_email' }, null));
    const switchAccount = vi.fn(async () => {});
    const signOut = vi.fn(async () => {});
    const api = fakeApi({ getMe: missing, getSpaces: missing });
    const router = createMemoryRouter(routes, { initialEntries: ['/'] });
    const { createQueryClient } = await import('./App.tsx');
    render(
      <AppProviders
        api={api}
        session={fakeSession({ switchAccount, signOut })}
        queryClient={createQueryClient()}
      >
        <RouterProvider router={router} />
      </AppProviders>,
    );
    await screen.findByRole('heading', { name: 'Your account has no email address.' });
    await waitFor(() =>
      expect(
        screen.getByRole('heading', { name: 'Your account has no email address.' }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByText(/Organizer needs an email to sign you in/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'account console' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\/account$/),
    );
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try another account' }));
    expect(switchAccount).toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
  });

  it('missing_email: a failed "Try another account" shows the sign-in failure message', async () => {
    mockMatchMedia();
    const { ApiError } = await import('@organizer/shared');
    const missing = () =>
      Promise.reject(new ApiError(403, 'missing_email', { error: 'missing_email' }, null));
    const switchAccount = vi.fn(() => Promise.reject(new Error('redirect failed')));
    const api = fakeApi({ getMe: missing, getSpaces: missing });
    const router = createMemoryRouter(routes, { initialEntries: ['/'] });
    const { createQueryClient } = await import('./App.tsx');
    render(
      <AppProviders
        api={api}
        session={fakeSession({ switchAccount })}
        queryClient={createQueryClient()}
      >
        <RouterProvider router={router} />
      </AppProviders>,
    );
    // the screen is rendered in one place (AccountGate), so it is not remounted when the second query fails
    await screen.findByRole('heading', { name: 'Your account has no email address.' });
    expect(
      screen.getAllByRole('heading', { name: 'Your account has no email address.' }),
    ).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Try another account' }));
    expect(await screen.findByText('Sign-in failed. Please try again.')).toBeInTheDocument();
  });

  it('Cmd/Ctrl+K opens the search palette; Esc closes it', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    renderAt(`/s/${sampleSpaces[1]!.id}/inbox`);
    await screen.findByRole('button', { name: /^Space: ?Family/ });
    await user.keyboard('{Control>}k{/Control}');
    const dialog = await screen.findByRole('dialog', { name: 'Search' });
    expect(within(dialog).getByRole('group', { name: 'Commands' })).toHaveTextContent(
      'Go to Agenda',
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull());
  });

  it('Cmd/Ctrl+K does nothing while typing in a text input or textarea', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    renderAt(`/s/${sampleSpaces[1]!.id}/inbox`);
    await screen.findByRole('button', { name: /^Space: ?Family/ });
    for (const tag of ['input', 'textarea'] as const) {
      const field = document.createElement(tag);
      document.body.appendChild(field);
      field.focus();
      await user.keyboard('{Control>}k{/Control}');
      await user.keyboard('{Meta>}k{/Meta}');
      expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
      field.remove();
    }
  });

  it('the switcher keeps the current section', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    const router = renderAt(`/s/${sampleSpaces[1]!.id}/calendar`);
    await user.click(await screen.findByRole('button', { name: /^Space: ?Family/ }));
    const menu = await screen.findByRole('menu');
    await user.click(within(menu).getAllByRole('menuitemradio')[3]!);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${sampleSpaces[3]!.id}/calendar`),
    );
  });

  it('sign-in buttons start the flow with the provider hint', async () => {
    mockMatchMedia();
    const signIn = vi.fn(async () => {});
    renderAt('/signin', fakeSession({ signedIn: false, signIn }));
    await userEvent.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
    expect(signIn).toHaveBeenCalledWith('github');
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
  });

  it('the callback opens the stored target', async () => {
    mockMatchMedia();
    saveReturnTo(`/s/${sampleSpaces[2]!.id}/tasks`);
    const router = renderAt('/auth/callback?code=1&state=2');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${sampleSpaces[2]!.id}/tasks`),
    );
    expect(localStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it.each(['/signin', '/auth/callback?code=1&state=2'])(
    'StrictMode, signed in: %s opens the stored target once, without the sign-in buttons',
    async (path) => {
      mockMatchMedia();
      const target = `/s/${sampleSpaces[2]!.id}/tasks`;
      saveReturnTo(target);
      const router = createMemoryRouter(routes, { initialEntries: [path] });
      const seen: string[] = [];
      let buttons = 0;
      router.subscribe((s) => {
        if (s.location.pathname !== seen.at(-1)) seen.push(s.location.pathname);
        buttons += screen.queryAllByRole('button', { name: /^Continue with/ }).length;
      });
      render(
        <StrictMode>
          <AppProviders api={fakeApi()} session={fakeSession()} queryClient={seededQueryClient()}>
            <RouterProvider router={router} />
          </AppProviders>
        </StrictMode>,
      );
      await screen.findByRole('heading', { level: 1, name: 'Tasks' });
      await act(() => new Promise((r) => setTimeout(r, 20)));
      expect(seen).toEqual([target]);
      expect(router.state.historyAction).toBe('REPLACE');
      expect(buttons).toBe(0);
      expect(localStorage.getItem(RETURN_TO_KEY)).toBeNull();
    },
  );

  it('/signin?again=1 keeps the sign-in screen and the target for a signed-in user', async () => {
    mockMatchMedia();
    saveReturnTo('/settings');
    const router = renderAt('/signin?again=1');
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
    // WSignIn.dc.html: the agreement line
    expect(screen.getByText(/By continuing you agree to the/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      '/privacy',
    );
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(router.state.location.pathname).toBe('/signin');
    expect(takeReturnTo()).toBe('/settings');
  });

  it('a failed callback without a user goes back to sign-in, no error page', async () => {
    mockMatchMedia();
    const router = renderAt(
      '/auth/callback?code=1&state=2',
      fakeSession({ signedIn: false, completeSignIn: async () => false }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    // the location changes before the sign-in screen has rendered: wait for the alert itself
    expect(await screen.findByRole('alert')).toHaveTextContent('Sign-in failed');
  });

  it('/ opens the last-used space, else the personal space', async () => {
    mockMatchMedia();
    localStorage.setItem(LAST_SPACE_KEY, sampleSpaces[3]!.id);
    let router = renderAt('/');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${sampleSpaces[3]!.id}/inbox`),
    );
    localStorage.setItem(LAST_SPACE_KEY, 'gone');
    router = renderAt('/');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${sampleSpaces[0]!.id}/inbox`),
    );
  });

  it('N and sidebar New → Capture open the Capture dialog; New → Task the empty task panel', async () => {
    mockMatchMedia();
    const personal = sampleSpaces[0]!.id;
    const router = renderAt(`/s/${personal}/inbox`);
    await screen.findByRole('navigation', { name: 'Sidebar' });
    await userEvent.keyboard('n');
    const dialog = await screen.findByRole('dialog', { name: 'Capture' });
    expect(within(dialog).getByText(`to Inbox · ${sampleSpaces[0]!.name}`)).toBeVisible();
    // typing an n in a field is just text
    const title = within(dialog).getByLabelText('Title');
    await userEvent.type(title, 'n');
    expect(title).toHaveValue('n');
    expect(within(dialog).getByRole('button', { name: 'Save · Enter' })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Capture' })).toBeNull());
    await userEvent.click(screen.getAllByRole('button', { name: /^New/ })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Capture/ }));
    expect(await screen.findByRole('dialog', { name: 'Capture' })).toBeVisible();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Capture' })).toBeNull());
    await userEvent.click(screen.getAllByRole('button', { name: /^New/ })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Task/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${personal}/tasks/new`));
    // a viewer cannot create
    const viewer = sampleSpaces[2]!.id;
    await act(() => router.navigate(`/s/${viewer}/inbox`));
    await userEvent.keyboard('n');
    expect(screen.queryByRole('dialog', { name: 'Capture' })).toBeNull();
  });

  it('D and sidebar New → Document create a document and open it with the cursor in the title', async () => {
    mockMatchMedia();
    const personal = sampleSpaces[0]!.id;
    const created: unknown[] = [];
    let n = 0;
    const doc = (id: string) => ({
      id,
      spaceId: personal,
      version: 1,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      createdBy: null,
      updatedBy: null,
      archivedAt: null,
      archivedBy: null,
      home: 'inbox',
      folderId: null,
      title: '',
      position: 'a0',
    });
    const api = fakeApi({
      request: (async (method: string, path: string, opts?: { body?: unknown }) => {
        if (method === 'POST' && path === '/api/documents') {
          created.push(opts?.body);
          n += 1;
          return doc(`00000000-0000-4000-8000-00000000d00${n}`);
        }
        const m = /^\/api\/documents\/([^/]+)$/.exec(path);
        if (method === 'GET' && m) return doc(m[1]!);
        throw new Error('not implemented');
      }) as never,
    });
    const router = renderAt(`/s/${personal}/inbox`, fakeSession(), api);
    await screen.findByRole('navigation', { name: 'Sidebar' });
    await userEvent.keyboard('d');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/s/${personal}/documents/00000000-0000-4000-8000-00000000d001`,
      ),
    );
    expect(created).toEqual([{ spaceId: personal, title: '' }]);
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveFocus());
    await act(() => router.navigate(`/s/${personal}/inbox`));
    await userEvent.click(screen.getAllByRole('button', { name: /^New/ })[0]!);
    await userEvent.click(await screen.findByRole('menuitem', { name: /Document/ }));
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/s/${personal}/documents/00000000-0000-4000-8000-00000000d002`,
      ),
    );
    // D still works while the task sheet is open (focus not in a field)
    await act(() => router.navigate(`/s/${personal}/tasks/new`));
    const sheet = await screen.findByRole('dialog');
    expect(sheet).toHaveAttribute('data-sheet');
    act(() => sheet.focus());
    await userEvent.keyboard('d');
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(
        `/s/${personal}/documents/00000000-0000-4000-8000-00000000d003`,
      ),
    );
    // a viewer cannot create
    const viewer = sampleSpaces[2]!.id;
    await act(() => router.navigate(`/s/${viewer}/inbox`));
    await userEvent.keyboard('d');
    expect(created).toHaveLength(3);
  });

  it('New menu: seven entries; while it is open a letter picks one (P, A, F; F in the current folder)', async () => {
    mockMatchMedia();
    const personal = sampleSpaces[0]!.id;
    const folder = '00000000-0000-4000-8000-0000000f0001';
    const posts: unknown[] = [];
    const api = fakeApi({
      request: (async (method: string, path: string, opts?: { body?: unknown }) => {
        if (method === 'POST' && path === '/api/folders') {
          posts.push(opts?.body);
          return {
            id: '00000000-0000-4000-8000-0000000f0002',
            spaceId: personal,
            parentId: folder,
            title: 'Receipts',
            position: 'a0',
            version: 1,
            createdAt: '2026-12-01T10:00:00.000Z',
            updatedAt: '2026-12-01T10:00:00.000Z',
            createdBy: null,
            updatedBy: null,
            archivedAt: null,
            archivedBy: null,
          };
        }
        throw new Error('not implemented');
      }) as never,
    });
    const router = renderAt(`/s/${personal}/inbox`, fakeSession(), api);
    await screen.findByRole('navigation', { name: 'Sidebar' });
    const openMenu = async () => {
      await userEvent.click(screen.getAllByRole('button', { name: /^New/ })[0]!);
      return screen.findByRole('menu', { name: 'New' });
    };
    const menu = await openMenu();
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map((i) => i.getAttribute('aria-keyshortcuts'))).toEqual([
      'N',
      'T',
      'D',
      'E',
      'P',
      'A',
      'F',
    ]);
    expect(within(menu).getByText('With an optional deadline')).toBeInTheDocument();
    expect(within(menu).getByText('An ongoing responsibility')).toBeInTheDocument();
    await userEvent.keyboard('p');
    expect(await screen.findByRole('dialog', { name: 'New project' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(`/s/${personal}/inbox`);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await openMenu();
    await userEvent.keyboard('a');
    expect(await screen.findByRole('dialog', { name: 'New area' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await openMenu();
    await userEvent.keyboard('t');
    await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${personal}/tasks/new`));
    await act(() => router.navigate(`/s/${personal}/resources/f/${folder}`));
    await openMenu();
    await userEvent.keyboard('f');
    const dialog = await screen.findByRole('dialog', { name: 'New folder' });
    await userEvent.type(within(dialog).getByLabelText('Folder name'), 'Receipts{Enter}');
    await waitFor(() =>
      expect(posts).toEqual([{ spaceId: personal, title: 'Receipts', parentId: folder }]),
    );
  });

  it('an unknown space shows Page not found', async () => {
    mockMatchMedia();
    renderAt('/s/00000000-0000-4000-8000-00000000ffff/inbox');
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
  });

  it('the switcher lists spaces personal first with roles and switches', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    const router = renderAt(`/s/${sampleSpaces[1]!.id}/inbox`);
    await user.click(screen.getByRole('button', { name: /^Space: ?Family/ }));
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitemradio');
    expect(items.map((i) => i.textContent)).toEqual([
      'PPersonal (personal)Only you',
      'BBook clubViewer · 12 members',
      'FFamilyOwner · 4 members',
      'WWorkEditor · 2 members',
    ]);
    expect(items[2]).toHaveAttribute('aria-checked', 'true');
    await user.click(items[3]!);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${sampleSpaces[3]!.id}/inbox`),
    );
    expect(localStorage.getItem(LAST_SPACE_KEY)).toBe(sampleSpaces[3]!.id);
  });

  it('creates a space and switches to it; validates the name', async () => {
    mockMatchMedia({ width: 1440 });
    const user = userEvent.setup();
    const api = fakeApi();
    const createSpace = vi.spyOn(api, 'createSpace');
    const router = renderAt(`/s/${sampleSpaces[1]!.id}/inbox`, fakeSession(), api);
    await user.click(screen.getByRole('button', { name: /^Space: ?Family/ }));
    await user.click(await screen.findByRole('menuitem', { name: 'Create space' }));
    const dialog = await screen.findByRole('dialog', { name: 'Create space' });
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Enter a name.');
    expect(createSpace).not.toHaveBeenCalled();
    await user.type(within(dialog).getByLabelText('Name'), '  Garden  ');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(createSpace).toHaveBeenCalledWith('Garden');
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/s\/.+\/inbox$/));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.pathname).not.toContain(sampleSpaces[1]!.id);
  });

  it('no_access shows the No access screen with Sign out', async () => {
    mockMatchMedia();
    const signOut = vi.fn(async () => {});
    renderAt(`/s/${sampleSpaces[1]!.id}/inbox`, fakeSession({ signOut }));
    setAppStatus({ noAccess: true });
    await userEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(signOut).toHaveBeenCalled();
  });

  it('session expired: the dialog keeps the URL as the return target', async () => {
    mockMatchMedia();
    const path = `/s/${sampleSpaces[1]!.id}/tasks`;
    const router = renderAt(path);
    setAppStatus({ sessionExpired: true });
    const dialog = await screen.findByRole('dialog', { name: 'Session expired' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign in again' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(takeReturnTo()).toBe(path);
  });
});
