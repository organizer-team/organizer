import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppProviders } from '../App.tsx';
import { fakeApi, fakeSession, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { routes } from '../routes.tsx';

function FullApp() {
  const [router] = useState(() =>
    createMemoryRouter(routes, { initialEntries: [`/s/${sampleSpaces[1]!.id}/inbox`] }),
  );
  const [qc] = useState(seededQueryClient);
  return (
    <AppProviders api={fakeApi()} session={fakeSession()} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>
  );
}

const meta: Meta = { title: 'Shell/AppShell', render: () => <FullApp /> };
export default meta;
type Story = StoryObj;

export const Desktop1440: Story = { globals: { viewport: { value: 'w1440', isRotated: false } } };
export const Tablet960: Story = { globals: { viewport: { value: 'w960', isRotated: false } } };
export const Narrow720: Story = { globals: { viewport: { value: 'w720', isRotated: false } } };
export const Phone390: Story = { globals: { viewport: { value: 'w390', isRotated: false } } };
