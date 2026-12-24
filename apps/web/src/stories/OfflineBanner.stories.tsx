import type { Meta, StoryObj } from '@storybook/react-vite';
import { ConnectionBanner } from '../components/ConnectionBanner.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

const meta: Meta = {
  title: 'Shell/OfflineBanner',
  render: () => (
    <div className="flex flex-col gap-4 bg-surface">
      <ConnectionBanner connection="offline" />
      <ConnectionBanner connection="unavailable" />
    </div>
  ),
};
export default meta;
type Story = StoryObj;

export const LightCalm: Story = lightCalm;
export const LightVivid: Story = lightVivid;
export const DarkCalm: Story = darkCalm;
export const DarkVivid: Story = darkVivid;
