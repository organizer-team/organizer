import type { Meta, StoryObj } from '@storybook/react-vite';
import { SpaceSwitcher } from '../components/SpaceSwitcher.tsx';
import { sampleSpaces } from '../fixtures.ts';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

const meta: Meta = {
  title: 'Spaces/SpaceSwitcher',
  render: () => (
    <div className="h-dvh w-64 bg-sidebar p-3 text-sidebar-ink">
      <SpaceSwitcher
        spaces={sampleSpaces}
        current={sampleSpaces[1]}
        defaultOpen
        modal={false}
        onSelect={() => {}}
        onCreate={() => {}}
        onSettings={() => {}}
        onDeleted={() => {}}
        deletedCount={1}
        triggerClassName="flex w-full items-center gap-3 rounded-md border border-sidebar-muted px-3 py-2 text-sm"
      />
    </div>
  ),
};
export default meta;
type Story = StoryObj;

export const LightCalm: Story = lightCalm;
export const LightVivid: Story = lightVivid;
export const DarkCalm: Story = darkCalm;
export const DarkVivid: Story = darkVivid;
