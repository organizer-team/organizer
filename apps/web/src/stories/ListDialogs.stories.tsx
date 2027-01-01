import type { Meta, StoryObj } from '@storybook/react-vite';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';
import { useEffect, useState } from 'react';
import { screen } from 'storybook/test';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { AppProviders } from '../App.tsx';
import { ArchiveDialog, ContainerDialog } from '../components/ContainerDialogs.tsx';
import { seededQueryClient } from '../fixtures.ts';
import { clearToasts, showToast, showUpdateFailed } from '../lib/toast.ts';
import { AskDateDialog } from '../components/task/AskDateDialog.tsx';
import { listRoutes, S, sampleProjects } from './list-data.ts';
import { storyApi } from './mock-api.ts';

function WithApi({ children }: { children: React.ReactNode }) {
  const [qc] = useState(seededQueryClient);
  const [router] = useState(() =>
    createMemoryRouter([
      { path: '*', element: <main className="min-h-dvh bg-surface">{children}</main> },
    ]),
  );
  return (
    <AppProviders api={storyApi(listRoutes())} queryClient={qc}>
      <RouterProvider router={router} />
    </AppProviders>
  );
}

function Toasts() {
  useEffect(() => {
    showToast('Task completed', {
      action: { label: 'Undo', onClick: () => {} },
      duration: 600_000,
    });
    showUpdateFailed();
    return clearToasts;
  }, []);
  return <main className="min-h-dvh bg-surface" />;
}

const meta: Meta = { title: 'Lists/Dialogs and toasts' };
export default meta;
type Story = StoryObj;

const create: Story = {
  render: () => (
    <WithApi>
      <ContainerDialog kind="project" spaceId={S} open onOpenChange={() => {}} />
    </WithApi>
  ),
};
const edit: Story = {
  render: () => (
    <WithApi>
      <ContainerDialog
        kind="project"
        spaceId={S}
        open
        onOpenChange={() => {}}
        editing={sampleProjects[0]!}
      />
    </WithApi>
  ),
};
const archive: Story = {
  render: () => (
    <WithApi>
      <ArchiveDialog kind="project" spaceId={S} target={sampleProjects[0]!} onClose={() => {}} />
    </WithApi>
  ),
  play: async () => {
    await screen.findByText('3 linked items are not linked anywhere else.');
  },
};
const ask: Story = {
  render: () => (
    <WithApi>
      <AskDateDialog
        task={{
          id: S,
          title: 'Water the plants',
          repeatRule: 'FREQ=WEEKLY;BYDAY=FR',
          repeatStart: '2026-01-02',
          completionsCount: 0,
          dueDate: null,
        }}
        onClose={() => {}}
        onConfirm={() => {}}
      />
    </WithApi>
  ),
};
const toasts: Story = { render: () => <Toasts /> };

export const CreateDialogLightCalm: Story = { ...create, ...lightCalm };
export const CreateDialogLightVivid: Story = { ...create, ...lightVivid };
export const CreateDialogDarkCalm: Story = { ...create, ...darkCalm };
export const CreateDialogDarkVivid: Story = { ...create, ...darkVivid };
export const EditDialogLightCalm: Story = { ...edit, ...lightCalm };
export const EditDialogLightVivid: Story = { ...edit, ...lightVivid };
export const EditDialogDarkCalm: Story = { ...edit, ...darkCalm };
export const EditDialogDarkVivid: Story = { ...edit, ...darkVivid };
export const ArchiveOptionsLightCalm: Story = { ...archive, ...lightCalm };
export const ArchiveOptionsLightVivid: Story = { ...archive, ...lightVivid };
export const ArchiveOptionsDarkCalm: Story = { ...archive, ...darkCalm };
export const ArchiveOptionsDarkVivid: Story = { ...archive, ...darkVivid };
export const AskDateLightCalm: Story = { ...ask, ...lightCalm };
export const AskDateLightVivid: Story = { ...ask, ...lightVivid };
export const AskDateDarkCalm: Story = { ...ask, ...darkCalm };
export const AskDateDarkVivid: Story = { ...ask, ...darkVivid };
export const ToastsLightCalm: Story = { ...toasts, ...lightCalm };
export const ToastsLightVivid: Story = { ...toasts, ...lightVivid };
export const ToastsDarkCalm: Story = { ...toasts, ...darkCalm };
export const ToastsDarkVivid: Story = { ...toasts, ...darkVivid };
