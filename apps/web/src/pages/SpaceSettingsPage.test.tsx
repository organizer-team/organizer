import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import {
  fakeApi,
  fakeSession,
  personalSpace,
  sampleMe,
  sampleSpaces,
  seededQueryClient,
} from '../fixtures.ts';
import { API, server, testApi } from '../test/msw.ts';
import { mockMatchMedia } from '../test-media.ts';
import { AccountNotDeletedScreen, kcActionStatus } from './CallbackPage.tsx';
import { DeletedSpacesPage } from './DeletedSpacesPage.tsx';
import { InvitePage, inviteErrorText } from './InvitePage.tsx';
import { SettingsPage } from './SettingsPage.tsx';
import { SpaceSettingsPage } from './SpaceSettingsPage.tsx';
import { ApiError } from '@organizer/shared';
import type { Session } from '../auth/session.tsx';
import { chooseOption } from '../test/select.ts';

const FAMILY = sampleSpaces[1]!.id; // owner
const WORK = sampleSpaces[3]!.id; // editor
const OTHER = '00000000-0000-4000-8000-0000000000bb';

interface Call {
  method: string;
  path: string;
  body: unknown;
}
const calls: Call[] = [];
async function record(request: Request) {
  const text = await request.text();
  const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  calls.push({ method: request.method, path: new URL(request.url).pathname, body });
  return body;
}

function spaceServer(opts: { leaveError?: string } = {}) {
  calls.length = 0;
  let members = [
    {
      userId: sampleMe.id,
      name: 'Alex Morgan',
      email: sampleMe.email,
      avatarUrl: null,
      role: 'owner',
    },
    { userId: OTHER, name: 'Sam Lee', email: 'sam@x.test', avatarUrl: null, role: 'editor' },
  ];
  let invites = [
    {
      id: '00000000-0000-4000-8000-0000000000c1',
      email: 'kim@x.test',
      role: 'viewer',
      status: 'pending',
      createdAt: '2026-12-20T10:00:00Z',
      createdBy: sampleMe.id,
      expiresAt: '2026-12-27T10:00:00Z',
    },
  ];
  server.use(
    http.get(`${API}/api/spaces/:id/members`, ({ request }) =>
      new URL(request.url).searchParams.get('former') === 'true'
        ? HttpResponse.json({
            members: [
              {
                userId: '00000000-0000-4000-8000-0000000000dd',
                name: 'Deleted user',
                email: null,
                avatarUrl: null,
                leftAt: '2026-12-01T10:00:00Z',
              },
            ],
          })
        : HttpResponse.json({ members }),
    ),
    http.patch(`${API}/api/spaces/:id/members/:userId`, async ({ request, params }) => {
      const body = (await record(request)) as { role: string };
      members = members.map((m) => (m.userId === params.userId ? { ...m, role: body.role } : m));
      return HttpResponse.json(members.find((m) => m.userId === params.userId));
    }),
    http.delete(`${API}/api/spaces/:id/members/:userId`, async ({ request, params }) => {
      await record(request);
      if (opts.leaveError) return HttpResponse.json({ error: opts.leaveError }, { status: 422 });
      members = members.filter((m) => m.userId !== params.userId);
      return new HttpResponse(null, { status: 204 });
    }),
    http.get(`${API}/api/spaces/:id/invites`, () =>
      HttpResponse.json({ items: invites, nextCursor: null }),
    ),
    http.post(`${API}/api/spaces/:id/invites`, async ({ request }) => {
      const body = (await record(request)) as { email: string; role: string };
      return HttpResponse.json(
        {
          id: '00000000-0000-4000-8000-0000000000c2',
          email: body.email,
          role: body.role,
          expiresAt: '2027-01-01T10:00:00Z',
          url: 'http://web.test/invite/tok123',
        },
        { status: 201 },
      );
    }),
    http.delete(`${API}/api/spaces/:id/invites/:inviteId`, async ({ request }) => {
      await record(request);
      invites = invites.map((i) => ({
        ...i,
        status: 'revoked',
        revokedAt: '2026-12-25T10:00:00Z',
      }));
      return HttpResponse.json(invites[0]);
    }),
    http.patch(`${API}/api/spaces/:id`, async ({ request }) => {
      await record(request);
      return HttpResponse.json({ ...sampleSpaces[1], name: 'Home' });
    }),
    http.delete(`${API}/api/spaces/:id`, async ({ request }) => {
      await record(request);
      return new HttpResponse(null, { status: 204 });
    }),
  );
}

function renderAt(
  path: string,
  routes: { path: string; element: React.ReactNode }[],
  session?: Session,
) {
  const fake = fakeApi();
  const api = testApi({ getMe: fake.getMe, getSpaces: fake.getSpaces, updateMe: fake.updateMe });
  const router = createMemoryRouter([...routes, { path: '*', element: <p>elsewhere</p> }], {
    initialEntries: [path],
  });
  render(
    <AppProviders api={api} session={session ?? fakeSession()} queryClient={seededQueryClient()}>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}
const settingsAt = (id: string) =>
  renderAt(`/s/${id}/settings`, [{ path: '/s/:spaceId/settings', element: <SpaceSettingsPage /> }]);

describe('Space settings', () => {
  it('owner: renames with baseVersion, changes a role, removes a member after confirmation', async () => {
    spaceServer();
    settingsAt(FAMILY);
    const name = await screen.findByRole('textbox', { name: 'Space name' });
    await userEvent.clear(name);
    await userEvent.type(name, 'Home');
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() =>
      expect(calls[0]).toMatchObject({ method: 'PATCH', body: { name: 'Home', baseVersion: 3 } }),
    );

    await chooseOption(await screen.findByRole('combobox', { name: 'Role of Sam Lee' }), 'Viewer');
    await waitFor(() =>
      expect(calls[1]).toMatchObject({ method: 'PATCH', body: { role: 'viewer' } }),
    );
    expect(await screen.findByText('Sam Lee is now viewer')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Remove Sam Lee' }));
    const dialog = await screen.findByRole('alertdialog').catch(() => screen.getByRole('dialog'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() =>
      expect(calls[2]).toMatchObject({
        method: 'DELETE',
        path: `/api/spaces/${FAMILY}/members/${OTHER}`,
      }),
    );
  });

  it('former members are listed on demand ("Deleted user")', async () => {
    spaceServer();
    settingsAt(FAMILY);
    await userEvent.click(await screen.findByRole('button', { name: 'Show former members' }));
    const list = await screen.findByRole('list', { name: 'Former members' });
    expect(within(list).getByText('Deleted user')).toBeInTheDocument();
  });

  it('invites: create shows the link once with Copy; revoke a pending one', async () => {
    spaceServer();
    settingsAt(FAMILY);
    const list = await screen.findByRole('list', { name: 'Invites' });
    expect(within(list).getByText('Pending')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('textbox', { name: 'Email' }), 'new@x.test');
    await chooseOption(screen.getByRole('combobox', { name: 'Role' }), 'Viewer');
    await userEvent.click(screen.getByRole('button', { name: 'Create invite link' }));
    expect(await screen.findByRole('textbox', { name: 'Invite link' })).toHaveValue(
      'http://web.test/invite/tok123',
    );
    expect(calls[0]).toMatchObject({
      method: 'POST',
      body: { email: 'new@x.test', role: 'viewer' },
    });
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Revoke invite for kim@x.test' }));
    expect(await within(list).findByText('Revoked')).toBeInTheDocument();
  });

  it('editor: no invites, no role controls, no delete; leave shows the API message', async () => {
    spaceServer({ leaveError: 'last_owner' });
    settingsAt(WORK);
    await screen.findByRole('list', { name: 'Members' });
    expect(screen.queryByRole('heading', { name: 'Invites' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: /Role of/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete space' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Leave space' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Leave' }));
    await waitFor(() =>
      expect(calls[0]).toMatchObject({
        method: 'DELETE',
        path: `/api/spaces/${WORK}/members/${sampleMe.id}`,
      }),
    );
    expect(await screen.findByText(/only owner/i)).toBeInTheDocument();
  });

  it('delete needs the space name typed exactly, then goes to the personal space', async () => {
    spaceServer();
    const router = settingsAt(FAMILY);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete space' }));
    const inDialog = (await screen.findAllByRole('button', { name: 'Delete space' })).at(-1)!;
    const typed = () => screen.getAllByRole('textbox', { name: 'Space name' }).at(-1)!;
    expect(inDialog).toBeDisabled();
    await userEvent.type(typed(), 'Famil');
    expect(inDialog).toBeDisabled();
    await userEvent.type(typed(), 'y');
    expect(inDialog).toBeEnabled();
    await userEvent.click(inDialog);
    await waitFor(() =>
      expect(calls.at(-1)).toMatchObject({ method: 'DELETE', path: `/api/spaces/${FAMILY}` }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe(`/s/${personalSpace.id}/inbox`),
    );
  });

  it('personal space: name only, no members, invites, leave or delete', async () => {
    spaceServer();
    settingsAt(personalSpace.id);
    expect(await screen.findByText(/Personal spaces can’t be shared/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Members' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Leave space' })).toBeNull();
  });
});

describe('Deleted spaces', () => {
  it('lists trashed spaces and restores one', async () => {
    let spaces = [
      {
        id: OTHER,
        name: 'Old club',
        deletedAt: '2026-12-20T10:00:00Z',
        deletedBy: sampleMe.id,
        purgeAt: '2027-01-19T10:00:00Z',
      },
    ];
    calls.length = 0;
    server.use(
      http.get(`${API}/api/spaces/trash`, () => HttpResponse.json({ spaces })),
      http.post(`${API}/api/spaces/:id/restore`, async ({ request }) => {
        await record(request);
        spaces = [];
        return HttpResponse.json({
          id: OTHER,
          name: 'Old club',
          role: 'owner',
          isPersonal: false,
          version: 2,
        });
      }),
    );
    renderAt('/spaces/deleted', [{ path: '/spaces/deleted', element: <DeletedSpacesPage /> }]);
    await userEvent.click(await screen.findByRole('button', { name: 'Restore Old club' }));
    expect(await screen.findByText('No deleted spaces.')).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ path: `/api/spaces/${OTHER}/restore` });
  });
});

const info = {
  spaceId: FAMILY,
  spaceName: 'Garden club',
  inviterName: 'Sam Lee',
  inviterAvatarUrl: null,
  role: 'editor',
  expiresAt: '2027-01-01T10:00:00Z',
};
const inviteAt = () =>
  renderAt('/invite/tok123', [
    { path: '/invite/:token', element: <InvitePage /> },
    { path: '/s/:spaceId/inbox', element: <p>space inbox</p> },
    { path: '/', element: <p>my spaces</p> },
  ]);

describe('Invite accept screen', () => {
  it('shows the space and inviter, Join accepts and opens the space', async () => {
    calls.length = 0;
    server.use(
      http.get(`${API}/api/invites/:token`, () => HttpResponse.json(info)),
      http.post(`${API}/api/invites/accept`, async ({ request }) => {
        await record(request);
        return HttpResponse.json({
          id: FAMILY,
          name: 'Garden club',
          role: 'editor',
          isPersonal: false,
          version: 1,
        });
      }),
    );
    inviteAt();
    expect(await screen.findByText('Sam Lee invited you as editor.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Join Garden club' }));
    expect(await screen.findByText('space inbox')).toBeInTheDocument();
    expect(calls[0]).toMatchObject({ body: { token: 'tok123' } });
  });

  it('Not now goes to my spaces and sends nothing (the invite stays pending); no Decline', async () => {
    calls.length = 0;
    let accepted = 0;
    server.use(
      http.get(`${API}/api/invites/:token`, () => HttpResponse.json(info)),
      http.post(`${API}/api/invites/accept`, () => {
        accepted += 1;
        return HttpResponse.json({}, { status: 500 });
      }),
    );
    inviteAt();
    await screen.findByText('Sam Lee invited you as editor.');
    expect(screen.queryByRole('button', { name: /Decline/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(await screen.findByText('my spaces')).toBeInTheDocument();
    expect(accepted).toBe(0);
  });

  const cases: [string, number, Record<string, unknown>, RegExp][] = [
    ['invite_not_found', 404, {}, /Invite not found/],
    ['invite_expired', 410, {}, /has expired/],
    ['invite_revoked', 410, {}, /was revoked/],
    ['invite_used', 410, {}, /already used/],
    ['space_deleted', 410, {}, /space was deleted/],
    ['invite_email_mismatch', 403, { maskedEmail: 'k***@x.test' }, /sent to k\*\*\*@x\.test/],
    ['email_not_verified', 403, {}, /Verify your email/],
    ['already_member', 409, { spaceId: WORK, spaceName: 'Work' }, /already have access to Work/],
  ];
  it.each(cases)('%s has its own message', async (code, status, extra, text) => {
    server.use(
      http.get(`${API}/api/invites/:token`, () =>
        HttpResponse.json({ error: code, ...extra }, { status }),
      ),
    );
    inviteAt();
    expect(await screen.findByText(text)).toBeInTheDocument();
    if (code === 'already_member')
      expect(screen.getByRole('link', { name: 'Open the space' })).toHaveAttribute(
        'href',
        `/s/${WORK}/inbox`,
      );
  });

  it('a refusal at accept (used meanwhile) replaces the screen', async () => {
    server.use(
      http.get(`${API}/api/invites/:token`, () => HttpResponse.json(info)),
      http.post(`${API}/api/invites/accept`, () =>
        HttpResponse.json({ error: 'invite_used' }, { status: 410 }),
      ),
    );
    inviteAt();
    await userEvent.click(await screen.findByRole('button', { name: 'Join Garden club' }));
    expect(await screen.findByText(/already used/)).toBeInTheDocument();
  });

  it('personal_space and unknown errors have messages', () => {
    expect(inviteErrorText(new ApiError(422, 'personal_space', {}, null)).title).toMatch(
      /can’t be shared/,
    );
    expect(inviteErrorText(new Error('x')).title).toBe('Couldn’t open the invite');
  });
});

describe('Settings: profile and account', () => {
  beforeEach(() => mockMatchMedia());
  it('display name autosaves (trimmed; empty = null)', async () => {
    calls.length = 0;
    const fake = fakeApi();
    const updateMe = vi.fn(fake.updateMe);
    render(
      <AppProviders
        api={{ ...fake, updateMe }}
        session={fakeSession()}
        queryClient={seededQueryClient()}
      >
        <RouterProvider
          router={createMemoryRouter([{ path: '/settings/:section', element: <SettingsPage /> }], {
            initialEntries: ['/settings/profile'],
          })}
        />
      </AppProviders>,
    );
    const input = await screen.findByRole('textbox', { name: 'Display name in Organizer' });
    expect(screen.getByText('alex@example.com')).toBeInTheDocument();
    await userEvent.type(input, '  Lex ');
    await waitFor(() => expect(updateMe).toHaveBeenCalledWith({ displayName: 'Lex' }));
    await userEvent.tab(); // blur after the debounced save: no second PATCH
    expect(updateMe.mock.calls.filter((c) => c[0].displayName === 'Lex')).toHaveLength(1);
    await userEvent.click(input);
    await userEvent.clear(input);
    await userEvent.tab();
    await waitFor(() => expect(updateMe).toHaveBeenLastCalledWith({ displayName: null }));
  });

  it('delete account: blocked spaces listed, confirm disabled', async () => {
    server.use(
      http.get(`${API}/api/me/deletion-check`, () =>
        HttpResponse.json({ blockedBy: [{ id: FAMILY, name: 'Family' }] }),
      ),
    );
    renderAt('/settings/account', [{ path: '/settings/:section', element: <SettingsPage /> }]);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete account' }));
    const list = await screen.findByRole('list', { name: 'Spaces you alone own' });
    expect(within(list).getByText('Family')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Delete account' });
    expect(buttons.at(-1)).toBeDisabled();
  });

  it('delete account: email typed → DELETE /api/me → Keycloak delete_account', async () => {
    calls.length = 0;
    const deleteAccount = vi.fn(async () => {});
    server.use(
      http.get(`${API}/api/me/deletion-check`, () => HttpResponse.json({ blockedBy: [] })),
      http.delete(`${API}/api/me`, async ({ request }) => {
        const body = (await record(request)) as { confirmEmail: string };
        if (body.confirmEmail.toLowerCase() !== 'alex@example.com')
          return HttpResponse.json({ error: 'email_mismatch' }, { status: 400 });
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderAt(
      '/settings/account',
      [{ path: '/settings/:section', element: <SettingsPage /> }],
      fakeSession({ deleteAccount }),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Delete account' }));
    const field = await screen.findByRole('textbox', { name: /Type your email/ });
    const confirm = screen.getAllByRole('button', { name: 'Delete account' }).at(-1)!;
    expect(confirm).toBeDisabled();
    await userEvent.type(field, 'ALEX@example.com');
    await userEvent.click(confirm);
    await waitFor(() => expect(deleteAccount).toHaveBeenCalled());
    expect(calls[0]).toMatchObject({
      method: 'DELETE',
      body: { confirmEmail: 'ALEX@example.com' },
    });
  });

  it('sole_owner from the API is explained', async () => {
    server.use(
      http.get(`${API}/api/me/deletion-check`, () => HttpResponse.json({ blockedBy: [] })),
      http.delete(`${API}/api/me`, () =>
        HttpResponse.json({ error: 'sole_owner', spaces: [] }, { status: 409 }),
      ),
    );
    renderAt('/settings/account', [{ path: '/settings/:section', element: <SettingsPage /> }]);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete account' }));
    await userEvent.type(
      await screen.findByRole('textbox', { name: /Type your email/ }),
      'alex@example.com',
    );
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete account' }).at(-1)!);
    expect(await screen.findByText(/only owner of a shared space/)).toBeInTheDocument();
  });

  it('kc_action return: cancelled or error shows "Your sign-in account was not deleted"', async () => {
    expect(kcActionStatus('http://web.test/auth/callback?code=1&kc_action_status=cancelled')).toBe(
      'cancelled',
    );
    expect(kcActionStatus('http://web.test/auth/callback?code=1')).toBeNull();
    const onDone = vi.fn();
    const onRetry = vi.fn();
    const { unmount } = render(
      <AccountNotDeletedScreen status="cancelled" onRetry={onRetry} onDone={onDone} />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Delete sign-in account' }));
    expect(onRetry).toHaveBeenCalled();
    expect(
      screen.getByRole('heading', { name: 'Your sign-in account was not deleted' }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back to sign-in' }));
    expect(onDone).toHaveBeenCalled();
    unmount();
    render(<AccountNotDeletedScreen status="error" onRetry={onRetry} onDone={onDone} />);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
