import { Navigate, Outlet, useParams, type RouteObject } from 'react-router';
import { AppShell } from './components/AppShell.tsx';
import { navEntries } from './nav.ts';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { PlaceholderPage } from './pages/PlaceholderPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { placeholderSpace } from './placeholder.ts';

/** The shell around every signed-in screen; outside a space (settings) it uses the placeholder space. */
function ShellLayout() {
  const { spaceId = placeholderSpace.id } = useParams();
  return (
    <AppShell spaceId={spaceId}>
      <Outlet />
    </AppShell>
  );
}

/** The app's routes; shared by the browser router and Storybook's memory router. */
export const routes: RouteObject[] = [
  { path: '/', element: <Navigate to={`/s/${placeholderSpace.id}/inbox`} replace /> },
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
        ],
      },
      { path: '/settings', element: <SettingsPage /> },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
];
