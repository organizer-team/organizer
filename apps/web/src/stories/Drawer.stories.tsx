import type { Meta, StoryObj } from '@storybook/react-vite';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppShell } from '../components/AppShell.tsx';
import { sampleMe, sampleSpaces } from '../fixtures.ts';
import { navEntries } from '../nav.ts';
import { PlaceholderPage } from '../pages/PlaceholderPage.tsx';

const meta: Meta = { title: 'Shell/Drawer' };
export default meta;

const space = sampleSpaces[1]!;

/** The narrow layout with the drawer open (focus trapped inside it). */
export const NarrowOpen: StoryObj = {
  globals: { viewport: { value: 'w720', isRotated: false } },
  render: () => {
    const router = createMemoryRouter(
      [
        {
          path: '/s/:spaceId/inbox',
          element: (
            <AppShell
              spaceId={space.id}
              layout="narrow"
              defaultDrawerOpen
              data={{
                spaces: sampleSpaces,
                user: { name: sampleMe.displayName, email: sampleMe.email, avatarUrl: null },
              }}
            >
              <PlaceholderPage entry={navEntries[0]!} />
            </AppShell>
          ),
        },
      ],
      { initialEntries: [`/s/${space.id}/inbox`] },
    );
    return <RouterProvider router={router} />;
  },
};
