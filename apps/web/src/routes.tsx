import { ApiError } from '@organizer/shared';
import { Mail, Settings, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentType } from 'react';
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  type RouteObject,
} from 'react-router';
import { documentPath, useCreateDocument } from './api/documents.ts';
import { useCreateSpace, useMe, useSpaces } from './api/hooks.ts';
import { saveReturnTo } from './auth/return-to.ts';
import { useSession } from './auth/session.tsx';
import { AppShell } from './components/AppShell.tsx';
import { ConnectionBanner } from './components/ConnectionBanner.tsx';
import { CreateSpaceDialog } from './components/CreateSpaceDialog.tsx';
import { NoAccessScreen } from './components/NoAccessScreen.tsx';
import { SessionExpiredDialog } from './components/SessionExpiredDialog.tsx';
import {
  EventPanelRoute,
  newEventPath,
  newTaskPath,
  TaskPanelRoute,
} from './components/task/PanelLayout.tsx';
import { Button } from './components/ui/button.tsx';
import { pickHomeSpace, readLastSpaceId, saveLastSpaceId } from './lib/last-space.ts';
import { setAppStatus, useAppStatus, watchOnline } from './lib/status.ts';
import { useLiveState, useLiveUpdates } from './live/live.ts';
import { navEntries, type NavEntry } from './nav.ts';
import { CallbackPage } from './pages/CallbackPage.tsx';
import { LegalPage } from './pages/LegalPage.tsx';
import { AgendaPage } from './pages/AgendaPage.tsx';
import { CalendarPage } from './pages/CalendarPage.tsx';
import { AreaPage, ProjectPage } from './pages/ContainerPage.tsx';
import { DocumentPage } from './pages/DocumentPage.tsx';
import { AreasPage, ProjectsPage } from './pages/ContainersPage.tsx';
import { TasksPage } from './pages/TasksPage.tsx';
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

/** The task and event panels nested under a screen route (`…/tasks/:taskId`, `…/events/:eventId`). */
const panelChildren: RouteObject[] = [
  { path: 'tasks/:taskId', element: <TaskPanelRoute /> },
  { path: 'events/:eventId', element: <EventPanelRoute /> },
];

/** The live stream told us we lost access to this space (removed, or the space was trashed). */
function SpaceAccessLost() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <h1 className="font-heading text-3xl font-semibold text-heading">No access to this space</h1>
      <p className="max-w-md text-muted">You were removed from this space or it was deleted.</p>
      <Button asChild size="lg">
        <a href="/">Go to my spaces</a>
      </Button>
    </main>
  );
}

const screens: Record<string, ComponentType> = {
  projects: ProjectsPage,
  areas: AreasPage,
  tasks: TasksPage,
  agenda: AgendaPage,
  calendar: CalendarPage,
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
  const live = useLiveUpdates();
  const { revoked } = useLiveState();
  const list = spaces.data ?? [];
  const spaceId =
    params.spaceId ?? pickHomeSpace(list, readLastSpaceId())?.id ?? me.data?.personalSpaceId ?? '';
  const known = list.some((s) => s.id === spaceId);
  const location = useLocation();
  const role = list.find((s) => s.id === spaceId)?.role;
  const canCreate = role === 'owner' || role === 'editor';
  const newTask = () => {
    if (!spaceId || !canCreate) return;
    void navigate(newTaskPath(location.pathname, spaceId), { state: { panel: true } });
  };
  const newEvent = () => {
    if (!spaceId || !canCreate) return;
    void navigate(newEventPath(location.pathname, spaceId), { state: { panel: true } });
  };
  const createDocument = useCreateDocument(spaceId);
  /** New → Document: an empty document in the Inbox, opened with the cursor in the title. */
  const newDocument = () => {
    if (!spaceId || !canCreate || createDocument.isPending) return;
    const from = { path: `${location.pathname}${location.search}`, label: 'Back' };
    createDocument.mutate(
      {},
      {
        onSuccess: (d) =>
          void navigate(documentPath(spaceId, d.id), { state: { from, focusTitle: true } }),
      },
    );
  };
  const newTaskRef = useRef(newTask);
  const newDocumentRef = useRef(newDocument);
  useEffect(() => {
    newTaskRef.current = newTask;
    newDocumentRef.current = newDocument;
  });
  useEffect(() => {
    if (params.spaceId && known) saveLastSpaceId(params.spaceId);
  }, [params.spaceId, known]);
  // `N`: Add → Task, `D`: Add → Document (not while typing in a field, not with a modifier)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k !== 'n' && k !== 'd') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      if (k === 'n') newTaskRef.current();
      else newDocumentRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (spaces.isError && !spaces.data)
    return <LoadError what="spaces" onRetry={() => void spaces.refetch()} />;
  if (params.spaceId && revoked.has(params.spaceId)) return <SpaceAccessLost />;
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
        live,
        onNewTask: canCreate ? newTask : undefined,
        onNewEvent: canCreate ? newEvent : undefined,
        onNewDocument: canCreate ? newDocument : undefined,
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
              ...navEntries.map((entry) => {
                const Screen = screens[entry.path];
                if (entry.path === 'tasks')
                  return {
                    path: 'tasks',
                    element: <TasksPage />,
                    children: [{ path: ':taskId', element: <TaskPanelRoute /> }],
                  };
                if (entry.path === 'agenda' || entry.path === 'calendar')
                  return {
                    path: entry.path,
                    element: Screen ? <Screen /> : null,
                    children: panelChildren,
                  };
                return {
                  path: entry.path,
                  element: Screen ? <Screen /> : <PlaceholderPage entry={entry} />,
                };
              }),
              { path: 'projects/:id', element: <ProjectPage />, children: panelChildren },
              { path: 'areas/:id', element: <AreaPage />, children: panelChildren },
              { path: 'documents/:id', element: <DocumentPage /> },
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
