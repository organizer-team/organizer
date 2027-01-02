import { ApiError } from '@organizer/shared';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  type RouteObject,
} from 'react-router';
import { useCreateEntity } from './api/entities.ts';
import { useCreateSpace, useMe, useSpaces } from './api/hooks.ts';
import { saveReturnTo } from './auth/return-to.ts';
import { useSession } from './auth/session.tsx';
import { AccountDeletedScreen, isAccountDeleted } from './components/AccountDeletedScreen.tsx';
import { AppShell } from './components/AppShell.tsx';
import { ConnectionBanner } from './components/ConnectionBanner.tsx';
import { CreateSpaceDialog } from './components/CreateSpaceDialog.tsx';
import { isMissingEmail, MissingEmailScreen } from './components/MissingEmailScreen.tsx';
import { NoAccessScreen } from './components/NoAccessScreen.tsx';
import { RouteError } from './components/RouteError.tsx';
import { SessionExpiredDialog } from './components/SessionExpiredDialog.tsx';
import { Button } from './components/ui/button.tsx';
import { pickHomeSpace, readLastSpaceId, saveLastSpaceId } from './lib/last-space.ts';
import { setAppStatus, useAppStatus, watchOnline } from './lib/status.ts';
import { setToastNavigator } from './lib/toast.ts';
import { useLiveState, useLiveUpdates } from './live/live.ts';
import { navEntries, type NavEntry } from './nav.ts';
import { CallbackPage } from './pages/CallbackPage.tsx';
import { DeletedSpacesPage } from './pages/DeletedSpacesPage.tsx';
import { EntityPage } from './pages/EntityPage.tsx';
import { InvitePage, InviteSignInPrompt } from './pages/InvitePage.tsx';
import { LegalPage } from './pages/LegalPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { PlaceholderPage } from './pages/PlaceholderPage.tsx';
import { SettingsIndex, SettingsPage } from './pages/SettingsPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';

const searchPlaceholderEntry: NavEntry = {
  path: 'search',
  title: 'Search',
  icon: Search,
  empty: 'Search results will appear here.',
};

/** The live stream told us we lost access to this space (removed, or the space was trashed). */
function SpaceAccessLost() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <h1 className="font-heading text-3xl font-semibold text-heading">No access to this space</h1>
      <p className="max-w-md text-muted">You were removed from this space or it was deleted.</p>
      <Button asChild>
        <a href="/">Go to my spaces</a>
      </Button>
    </main>
  );
}

function Loading() {
  return (
    <div aria-busy="true" className="flex min-h-dvh items-center justify-center bg-surface">
      <span className="sr-only">Loading</span>
    </div>
  );
}

/** Remembers the full URL and goes to the sign-in screen. */
function RedirectToSignIn() {
  const location = useLocation();
  const target = `${location.pathname}${location.search}${location.hash}`;
  saveReturnTo(target);
  return <Navigate to="/signin" replace />;
}

function AccountGate() {
  const me = useMe();
  const spaces = useSpaces();
  if (isAccountDeleted(me.error)) return <AccountDeletedScreen />;
  if (isMissingEmail(me.error) || isMissingEmail(spaces.error)) return <MissingEmailScreen />;
  return <Outlet />;
}

/** Every protected route: signed out → `/signin`; no access, session expired and connection states. */
function RequireAuth() {
  const session = useSession();
  const status = useAppStatus();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => watchOnline(), []);
  if (session.isLoading) return <Loading />;
  if (!session.signedIn)
    return location.pathname.startsWith('/invite/') ? <InviteSignInPrompt /> : <RedirectToSignIn />;
  if (status.noAccess) {
    return <NoAccessScreen onSignOut={() => session.signOut()} />;
  }
  return (
    <>
      <AccountGate />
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

/** `/`: the last-used space of this device if still mine, else the personal space. */
function HomeRedirect() {
  const spaces = useSpaces();
  if (spaces.isPending) return <Loading />;
  if (isMissingEmail(spaces.error)) return <Loading />;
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
  const createSpace = useCreateSpace();
  const [creatingSpace, setCreatingSpace] = useState(false);
  const live = useLiveUpdates();
  const { revoked } = useLiveState();

  useEffect(() => {
    setToastNavigator((to) => void navigate(to));
    return () => setToastNavigator(null);
  }, [navigate]);

  const list = spaces.data ?? [];
  const spaceId =
    params.spaceId ?? pickHomeSpace(list, readLastSpaceId())?.id ?? me.data?.personalSpaceId ?? '';
  const known = list.some((s) => s.id === spaceId);
  const role = list.find((s) => s.id === spaceId)?.role;
  const canCreate = role === 'owner' || role === 'editor';
  const createEntity = useCreateEntity(spaceId);

  useEffect(() => {
    if (params.spaceId && known) saveLastSpaceId(params.spaceId);
  }, [params.spaceId, known]);

  const quickCreate = (opts: {
    title: string;
    paraRole?: 'inbox' | 'project' | 'area' | 'resource';
    isTask?: boolean;
  }) => {
    if (!spaceId || !canCreate || createEntity.isPending) return;
    createEntity.mutate(
      {
        title: opts.title,
        paraRole: opts.paraRole ?? 'inbox',
        isTask: opts.isTask,
      },
      {
        onSuccess: (entity) => void navigate(`/s/${spaceId}/e/${entity.id}`),
      },
    );
  };

  if (isAccountDeleted(me.error) || isAccountDeleted(spaces.error)) return <AccountDeletedScreen />;
  if (isMissingEmail(me.error) || isMissingEmail(spaces.error)) return null;
  if (spaces.isError && !spaces.data)
    return <LoadError what="spaces" onRetry={() => void spaces.refetch()} />;
  if (params.spaceId && revoked.has(params.spaceId)) return <SpaceAccessLost />;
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
        live,
        onCapture: canCreate
          ? () => quickCreate({ title: 'Untitled', paraRole: 'inbox' })
          : undefined,
        onNewTask: canCreate
          ? () => quickCreate({ title: 'New task', paraRole: 'inbox', isTask: true })
          : undefined,
        onNewDocument: canCreate
          ? () => quickCreate({ title: 'Untitled document', paraRole: 'resource' })
          : undefined,
        onNewProject: canCreate
          ? () => quickCreate({ title: 'New project', paraRole: 'project' })
          : undefined,
        onNewArea: canCreate
          ? () => quickCreate({ title: 'New area', paraRole: 'area' })
          : undefined,
        onNewResource: canCreate
          ? () => quickCreate({ title: 'New resource', paraRole: 'resource' })
          : undefined,
        onCreateSpace: () => {
          createSpace.reset();
          setCreatingSpace(true);
        },
      }}
    >
      <Outlet />
      <CreateSpaceDialog
        open={creatingSpace}
        onOpenChange={setCreatingSpace}
        pending={createSpace.isPending}
        error={createSpace.isError ? createErrorText(createSpace.error) : null}
        onSubmit={(name) =>
          createSpace.mutate(name, {
            onSuccess: (space) => {
              setCreatingSpace(false);
              void navigate(`/s/${space.id}/inbox`);
            },
          })
        }
      />
    </AppShell>
  );
}

/** Every route gets the error boundary (the nearest one catches, so the shell stays around a screen). */
export function withErrorBoundaries(list: RouteObject[]): RouteObject[] {
  return list.map(
    (r) =>
      ({
        ...r,
        errorElement: r.errorElement ?? <RouteError />,
        ...(r.children ? { children: withErrorBoundaries(r.children) } : {}),
      }) as RouteObject,
  );
}

/** The app's routes; shared by the browser router, tests and Storybook's memory router. */
export const routes: RouteObject[] = withErrorBoundaries([
  { path: '/signin', element: <SignInPage /> },
  { path: '/sign-in', element: <SignInPage /> },
  { path: '/auth/callback', element: <CallbackPage /> },
  { path: '/callback', element: <CallbackPage /> },
  { path: '/terms', element: <LegalPage title="Terms" /> },
  { path: '/privacy', element: <LegalPage title="Privacy" /> },
  { path: '/legal/terms', element: <LegalPage title="Terms" /> },
  { path: '/legal/privacy', element: <LegalPage title="Privacy" /> },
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
              { path: 'search', element: <PlaceholderPage entry={searchPlaceholderEntry} /> },
              { path: 'e/:entityId', element: <EntityPage /> },
            ],
          },
          { path: '/settings', element: <SettingsIndex /> },
          { path: '/settings/:section', element: <SettingsPage /> },
          { path: '/spaces/deleted', element: <DeletedSpacesPage /> },
        ],
      },
      { path: '/invite/:token', element: <InvitePage /> },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
]);
