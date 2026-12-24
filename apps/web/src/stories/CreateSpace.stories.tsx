import type { Meta, StoryObj } from '@storybook/react-vite';
import { CreateSpaceDialog } from '../components/CreateSpaceDialog.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

const meta: Meta = {
  title: 'Spaces/CreateSpaceDialog',
  render: () => <CreateSpaceDialog open onOpenChange={() => {}} onSubmit={() => {}} />,
};
export default meta;
type Story = StoryObj;

export const LightCalm: Story = lightCalm;
export const LightVivid: Story = lightVivid;
export const DarkCalm: Story = darkCalm;
export const DarkVivid: Story = darkVivid;
