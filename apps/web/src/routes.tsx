import { ApiError } from '@organizer/shared';
import { Mail, Settings, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  type RouteObject,
} from 'react-router';
import { useCreateSpace, useMe, useSpaces } from './api/hooks.ts';
import { saveReturnTo } from './auth/return-to.ts';
import { useSession } from './auth/session.tsx';
import { AppShell } from './components/AppShell.tsx';
import { ConnectionBanner } from './components/ConnectionBanner.tsx';
import { CreateSpaceDialog } from './components/CreateSpaceDialog.tsx';
import { NoAccessScreen } from './components/NoAccessScreen.tsx';
import { SessionExpiredDialog } from './components/SessionExpiredDialog.tsx';
import { Button } from './components/ui/button.tsx';
import { pickHomeSpace, readLastSpaceId, saveLastSpaceId } from './lib/last-space.ts';
import { setAppStatus, useAppStatus, watchOnline } from './lib/status.ts';
import { navEntries, type NavEntry } from './nav.ts';
import { CallbackPage } from './pages/CallbackPage.tsx';
import { LegalPage } from './pages/LegalPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { PlaceholderPage } from './pages/PlaceholderPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';

const spaceSettingsEntry: NavEntry = {
  path: 'settings',
  title: 'Space settings',
  icon: Settings,
  empty: 'Space settings are coming soon.',
};
const deletedSpacesEntry: NavEntry = {
  path: 'spaces/deleted',
  title: 'Deleted spaces',
  icon: Trash2,
  empty: 'No deleted spaces.',
};
const inviteEntry: NavEntry = {
  path: 'invite',
  title: 'Invitation',
  icon: Mail,
  empty: 'Invitations open here soon.',
};

function Loading() {
  return (
    <div aria-busy="true" className="flex min-h-dvh items-center justify-center bg-surface">
      <span className="sr-only">Loading</span>
    </div>
  );
}

/** Remembers the full URL (ON-05) and goes to the sign-in screen. */
function RedirectToSignIn() {
  const location = useLocation();
  const target = `${location.pathname}${location.search}${location.hash}`;
  saveReturnTo(target);
  return <Navigate to="/signin" replace />;
}

/** Every protected route: signed out → `/signin`; no access, session expired and connection states. */
function RequireAuth() {
  const session = useSession();
  const status = useAppStatus();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => watchOnline(), []);
  if (session.isLoading) return <Loading />;
  if (!session.signedIn) return <RedirectToSignIn />;
  if (status.noAccess) {
    return <NoAccessScreen onSignOut={() => void session.signOut()} />;
  }
  return (
    <>
      <Outlet />
      <SessionExpiredDialog
        open={status.sessionExpired}
        onSignIn={() => {
          saveReturnTo(`${location.pathname}${location.search}${location.hash}`);
          setAppStatus({ sessionExpired: false });
          void navigate('/signin?again=1');
        }}
      />
    </>
  );
}

function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <p>Couldn&apos;t load {what}.</p>
      <Button onClick={onRetry}>Retry</Button>
    </main>
  );
}

/** `/`: the last-used space of this device if still mine, else the personal space (ON-04). */
function HomeRedirect() {
  const spaces = useSpaces();
  if (spaces.isPending) return <Loading />;
  if (spaces.isError) return <LoadError what="spaces" onRetry={() => void spaces.refetch()} />;
  const home = pickHomeSpace(spaces.data, readLastSpaceId());
  if (!home) return <LoadError what="spaces" onRetry={() => void spaces.refetch()} />;
  return <Navigate to={`/s/${home.id}/inbox`} replace />;
}

function createErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 400) return 'Enter a name of 1 to 100 characters.';
  return "Couldn't create the space. Try again.";
}

/** The shell around every signed-in screen, with the real user and spaces. */
function ShellLayout() {
  const params = useParams();
  const navigate = useNavigate();
  const status = useAppStatus();
  const me = useMe();
  const spaces = useSpaces();
  const create = useCreateSpace();
  const [creating, setCreating] = useState(false);
  const list = spaces.data ?? [];
  const spaceId =
    params.spaceId ?? pickHomeSpace(list, readLastSpaceId())?.id ?? me.data?.personalSpaceId ?? '';
  const known = list.some((s) => s.id === spaceId);
  useEffect(() => {
    if (params.spaceId && known) saveLastSpaceId(params.spaceId);
  }, [params.spaceId, known]);
  if (spaces.isError && !spaces.data)
    return <LoadError what="spaces" onRetry={() => void spaces.refetch()} />;
  // NV-07: a space that is not mine (unknown, no access, deleted) shows the not-found screen
  if (params.spaceId && spaces.data && !known) return <NotFoundPage />;
  return (
    <AppShell
      spaceId={spaceId}
      banner={<ConnectionBanner connection={status.connection} />}
      data={{
        spaces: list,
        user: me.data
          ? { name: me.data.displayName, email: me.data.email, avatarUrl: me.data.avatarUrl }
          : undefined,
        onCreateSpace: () => {
          create.reset();
          setCreating(true);
        },
      }}
    >
      <Outlet />
      <CreateSpaceDialog
        open={creating}
        onOpenChange={setCreating}
        pending={create.isPending}
        error={create.isError ? createErrorText(create.error) : null}
        onSubmit={(name) =>
          create.mutate(name, {
            onSuccess: (space) => {
              setCreating(false);
              void navigate(`/s/${space.id}/inbox`);
            },
          })
        }
      />
    </AppShell>
  );
}

/** The app's routes; shared by the browser router, tests and Storybook's memory router. */
export const routes: RouteObject[] = [
  { path: '/signin', element: <SignInPage /> },
  { path: '/auth/callback', element: <CallbackPage /> },
  { path: '/terms', element: <LegalPage title="Terms" /> },
  { path: '/privacy', element: <LegalPage title="Privacy" /> },
  {
    element: <RequireAuth />,
    children: [
      { path: '/', element: <HomeRedirect /> },
      {
        element: <ShellLayout />,
        children: [
          {
            path: '/s/:spaceId',
            children: [
              { index: true, element: <Navigate to="inbox" replace /> },
              ...navEntries.map((entry) => ({
                path: entry.path,
                element: <PlaceholderPage entry={entry} />,
              })),
              { path: 'settings', element: <PlaceholderPage entry={spaceSettingsEntry} /> },
            ],
          },
          { path: '/settings', element: <SettingsPage /> },
          { path: '/spaces/deleted', element: <PlaceholderPage entry={deletedSpacesEntry} /> },
          { path: '/invite/:token', element: <PlaceholderPage entry={inviteEntry} /> },
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
];
