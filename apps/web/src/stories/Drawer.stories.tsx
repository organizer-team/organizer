import type { Meta, StoryObj } from '@storybook/react-vite';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppShell } from '../components/AppShell.tsx';
import { navEntries } from '../nav.ts';
import { PlaceholderPage } from '../pages/PlaceholderPage.tsx';
import { placeholderSpace } from '../placeholder.ts';

const meta: Meta = { title: 'Shell/Drawer' };
export default meta;

/** The narrow layout with the drawer open (focus trapped inside it). */
export const NarrowOpen: StoryObj = {
  globals: { viewport: { value: 'w720', isRotated: false } },
  render: () => {
    const router = createMemoryRouter(
      [
        {
          path: '/s/:spaceId/inbox',
          element: (
            <AppShell spaceId={placeholderSpace.id} layout="narrow" defaultDrawerOpen>
              <PlaceholderPage entry={navEntries[0]!} />
            </AppShell>
          ),
        },
      ],
      { initialEntries: [`/s/${placeholderSpace.id}/inbox`] },
    );
    return <RouterProvider router={router} />;
  },
};
