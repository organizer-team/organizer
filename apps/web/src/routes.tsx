import { ApiError, inboxEntryLabel } from '@organizer/shared';
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react';
import {
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  type RouteObject,
} from 'react-router';
import { documentPath, useCreateDocument } from './api/documents.ts';
import { useFolderActions } from './api/storage.ts';
import { useCounts } from './api/para.ts';
import { useTrashedSpaces } from './api/people.ts';
import { useCreateSpace, useMe, useSpaces } from './api/hooks.ts';
import { saveReturnTo } from './auth/return-to.ts';
import { useSession } from './auth/session.tsx';
import { AppShell } from './components/AppShell.tsx';
import { SendToProvider } from './components/SendToProvider.tsx';
import { ConnectionBanner } from './components/ConnectionBanner.tsx';
import { ContainerDialog } from './components/ContainerDialogs.tsx';
import { CreateSpaceDialog } from './components/CreateSpaceDialog.tsx';
import { NameDialog } from './components/storage/pickers.tsx';
import { NoAccessScreen } from './components/NoAccessScreen.tsx';
import { SessionExpiredDialog } from './components/SessionExpiredDialog.tsx';
import { AccountDeletedScreen, isAccountDeleted } from './components/AccountDeletedScreen.tsx';
import { isMissingEmail, MissingEmailScreen } from './components/MissingEmailScreen.tsx';
import { RouteError } from './components/RouteError.tsx';
import { SearchPalette, type PaletteCommand } from './components/search/SearchPalette.tsx';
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
import { navEntries } from './nav.ts';
import { CallbackPage } from './pages/CallbackPage.tsx';
import { LegalPage } from './pages/LegalPage.tsx';
import { ActivityPage } from './pages/ActivityPage.tsx';
import { AgendaPage } from './pages/AgendaPage.tsx';
import { CalendarPage } from './pages/CalendarPage.tsx';
import { AreaPage, ProjectPage } from './pages/ContainerPage.tsx';
import { DocumentPage } from './pages/DocumentPage.tsx';
import { AreasPage, ProjectsPage } from './pages/ContainersPage.tsx';
import { TasksPage } from './pages/TasksPage.tsx';
import { TaskLogsPage } from './pages/TaskLogsPage.tsx';
import { ArchivePage } from './pages/ArchivePage.tsx';
import { InboxPage } from './pages/InboxPage.tsx';
import { setToastNavigator, showToast } from './lib/toast.ts';
import { useCaptureEntry } from './api/inbox.ts';
import { CaptureDialog } from './components/inbox/classify.tsx';
import { InboxItemPanelRoute } from './components/inbox/InboxItemPanel.tsx';
import { ItemRoute } from './components/item/KindSwitch.tsx';
import { ResourcesPage } from './pages/ResourcesPage.tsx';
import { TrashPage } from './pages/TrashPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { PlaceholderPage } from './pages/PlaceholderPage.tsx';
import { SettingsIndex, SettingsPage } from './pages/SettingsPage.tsx';
import { DeletedSpacesPage } from './pages/DeletedSpacesPage.tsx';
import { InvitePage, InviteSignInPrompt } from './pages/InvitePage.tsx';
import { SearchPage } from './pages/SearchPage.tsx';
import { SpaceSettingsPage } from './pages/SpaceSettingsPage.tsx';
import { SignInPage } from './pages/SignInPage.tsx';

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
      <Button asChild>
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
  activity: ActivityPage,
  inbox: InboxPage,
  resources: ResourcesPage,
  archive: ArchivePage,
  trash: TrashPage,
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

/**
 * ON-02 c2 and c6: a token without email or a deleted account (403 `account_deleted` from `/api/me`)
 * sees one screen on every protected route. The missing-email screen is rendered only here (from
 * `/api/me` or `/api/spaces`), so its state (a failed account switch) survives either query failing.
 */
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

/** `/`: the last-used space of this device if still mine, else the personal space (ON-04). */
function HomeRedirect() {
  const spaces = useSpaces();
  if (spaces.isPending) return <Loading />;
  if (isMissingEmail(spaces.error)) return <Loading />; // AccountGate shows the screen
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
  // a toast's "Open" follows the router (the toasts render outside it)
  useEffect(() => {
    setToastNavigator((to) => void navigate(to));
    return () => setToastNavigator(null);
  }, [navigate]);
  const list = spaces.data ?? [];
  const spaceId =
    params.spaceId ?? pickHomeSpace(list, readLastSpaceId())?.id ?? me.data?.personalSpaceId ?? '';
  const known = list.some((s) => s.id === spaceId);
  const counts = useCounts(spaceId, known);
  const trashedSpaces = useTrashedSpaces();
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
  /** New → Project / Area: the existing create dialogs, over the current screen. */
  const [newContainer, setNewContainer] = useState<'project' | 'area' | null>(null);
  /** New → Folder: in the current Resources folder, else in the Resources root (`null`). */
  const [newFolderIn, setNewFolderIn] = useState<string | null | undefined>(undefined);
  const folderActions = useFolderActions(spaceId);
  const newFolder = () => {
    if (!spaceId || !canCreate) return;
    const here = new RegExp(`^/s/${spaceId}/resources/f/([^/]+)`).exec(location.pathname);
    setNewFolderIn(here ? decodeURIComponent(here[1]!) : null);
  };
  /** New → Capture (N): a neutral entry in this space's Inbox (CC-01). */
  const [capturing, setCapturing] = useState(false);
  const captureEntry = useCaptureEntry(spaceId);
  const capture = () => {
    if (!spaceId || !canCreate) return;
    setCapturing(true);
  };
  const captureRef = useRef(capture);
  const newTaskRef = useRef(newTask);
  const newDocumentRef = useRef(newDocument);
  useEffect(() => {
    captureRef.current = capture;
    newTaskRef.current = newTask;
    newDocumentRef.current = newDocument;
  });
  useEffect(() => {
    if (params.spaceId && known) saveLastSpaceId(params.spaceId);
  }, [params.spaceId, known]);
  const [searching, setSearching] = useState(false);
  // Cmd/Ctrl+K: the search palette (not inside the editor, whose own Ctrl+K adds a link, nor in a
  // text field; the palette's own field is fine). Attached in useLayoutEffect so it is active as
  // soon as the shell paints.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey)
        return;
      const t = e.target as HTMLElement | null;
      if (t?.isContentEditable) return;
      if (
        t &&
        !t.hasAttribute('data-palette-input') &&
        (t.tagName === 'TEXTAREA' ||
          (t instanceof HTMLInputElement &&
            !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(t.type)))
      )
        return;
      e.preventDefault();
      setSearching(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const go = (to: string) => () => void navigate(to);
  const commands: PaletteCommand[] = [
    ...(canCreate
      ? [
          { id: 'new-task', label: 'New task', run: newTask },
          { id: 'new-document', label: 'New document', run: newDocument },
          { id: 'new-event', label: 'New event', run: newEvent },
        ]
      : []),
    ...(['agenda', 'tasks', 'projects', 'areas', 'inbox', 'calendar'] as const).map((s) => ({
      id: `go-${s}`,
      label: `Go to ${s[0]!.toUpperCase()}${s.slice(1)}`,
      run: go(`/s/${spaceId}/${s}`),
    })),
    ...list
      .filter((s) => s.id !== spaceId)
      .map((s) => ({
        id: `space-${s.id}`,
        label: `Switch to ${s.name}`,
        run: go(`/s/${s.id}/inbox`),
      })),
  ];
  // `N`: New → Capture, `D`: New → Document (not while typing in a field, not with a modifier)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k !== 'n' && k !== 'd') return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      // the task/event sheet does not block them; any other dialog, popover or menu does
      if (
        document.querySelector('[role="dialog"]:not([data-sheet]), [role="menu"], [role="listbox"]')
      )
        return;
      e.preventDefault();
      if (k === 'n') captureRef.current();
      else newDocumentRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (isAccountDeleted(me.error) || isAccountDeleted(spaces.error)) return <AccountDeletedScreen />;
  if (isMissingEmail(me.error) || isMissingEmail(spaces.error)) return null; // AccountGate shows it
  if (spaces.isError && !spaces.data)
    return <LoadError what="spaces" onRetry={() => void spaces.refetch()} />;
  if (params.spaceId && revoked.has(params.spaceId)) return <SpaceAccessLost />;
  // NV-07: a space that is not mine (unknown, no access, deleted) shows the not-found screen
  if (params.spaceId && spaces.data && !known) return <NotFoundPage />;
  return (
    <SendToProvider spaceId={spaceId} canEdit={canCreate}>
      <AppShell
        spaceId={spaceId}
        banner={<ConnectionBanner connection={status.connection} />}
        data={{
          spaces: list,
          user: me.data
            ? { name: me.data.displayName, email: me.data.email, avatarUrl: me.data.avatarUrl }
            : undefined,
          live,
          onCapture: canCreate ? capture : undefined,
          onNewTask: canCreate ? newTask : undefined,
          onNewEvent: canCreate ? newEvent : undefined,
          onNewDocument: canCreate ? newDocument : undefined,
          onNewProject: canCreate ? () => setNewContainer('project') : undefined,
          onNewArea: canCreate ? () => setNewContainer('area') : undefined,
          onNewFolder: canCreate ? newFolder : undefined,
          onSearch: () => setSearching(true),
          counts: counts.data,
          deletedSpacesCount: trashedSpaces.data?.length,
          onCreateSpace: () => {
            create.reset();
            setCreating(true);
          },
        }}
      >
        <Outlet />
        <CaptureDialog
          open={capturing}
          spaceName={list.find((s) => s.id === spaceId)?.name ?? ''}
          saving={captureEntry.isPending}
          onClose={() => setCapturing(false)}
          onSave={(v) =>
            captureEntry.mutateAsync({ title: v.title, text: v.text }).then((e) => {
              setCapturing(false);
              showToast(`Saved “${inboxEntryLabel(e)}” to the Inbox`);
            })
          }
        />
        <SearchPalette
          open={searching}
          onOpenChange={setSearching}
          spaceId={spaceId}
          commands={commands}
        />
        {spaceId && (
          <ContainerDialog
            kind={newContainer ?? 'project'}
            spaceId={spaceId}
            open={newContainer !== null}
            onOpenChange={(o) => !o && setNewContainer(null)}
          />
        )}
        <NameDialog
          open={newFolderIn !== undefined}
          title="New folder"
          label="Folder name"
          submitLabel="Create"
          onClose={() => setNewFolderIn(undefined)}
          onSubmit={(name) => {
            const parentId = newFolderIn ?? null;
            setNewFolderIn(undefined);
            folderActions.create.mutate({ parentId, title: name });
          }}
        />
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
    </SendToProvider>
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
              { path: 'tasks/:taskId/logs', element: <TaskLogsPage /> },
              ...navEntries.map((entry) => {
                const Screen = screens[entry.path];
                if (entry.path === 'tasks')
                  return {
                    path: 'tasks',
                    element: <TasksPage />,
                    children: [{ path: ':taskId', element: <TaskPanelRoute /> }],
                  };
                if (entry.path === 'inbox')
                  return {
                    path: 'inbox',
                    element: <InboxPage />,
                    children: [
                      ...panelChildren,
                      { path: 'items/:itemId', element: <InboxItemPanelRoute /> },
                    ],
                  };
                if (
                  entry.path === 'agenda' ||
                  entry.path === 'calendar' ||
                  entry.path === 'activity' ||
                  entry.path === 'inbox' ||
                  entry.path === 'resources' ||
                  entry.path === 'archive'
                )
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
              {
                path: 'resources/f/:folderId',
                element: <ResourcesPage />,
                children: panelChildren,
              },
              { path: 'projects/:id', element: <ProjectPage />, children: panelChildren },
              { path: 'areas/:id', element: <AreaPage />, children: panelChildren },
              { path: 'documents/:id', element: <DocumentPage /> },
              // the kind-neutral item URL (CC-06): resolves the live kind and opens it there
              { path: 'items/:id', element: <ItemRoute /> },
              { path: 'search', element: <SearchPage /> },
              { path: 'settings', element: <SpaceSettingsPage /> },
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
