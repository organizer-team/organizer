import type { Meta, StoryObj } from '@storybook/react-vite';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { placeholderSpace } from '../placeholder.ts';
import { routes } from '../routes.tsx';

function FullApp() {
  const router = createMemoryRouter(routes, {
    initialEntries: [`/s/${placeholderSpace.id}/inbox`],
  });
  return <RouterProvider router={router} />;
}

const meta: Meta = { title: 'Shell/AppShell', render: () => <FullApp /> };
export default meta;
type Story = StoryObj;

export const Desktop1440: Story = { globals: { viewport: { value: 'w1440', isRotated: false } } };
export const Tablet960: Story = { globals: { viewport: { value: 'w960', isRotated: false } } };
export const Narrow720: Story = { globals: { viewport: { value: 'w720', isRotated: false } } };
