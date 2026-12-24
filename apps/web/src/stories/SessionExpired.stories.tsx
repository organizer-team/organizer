import type { Meta, StoryObj } from '@storybook/react-vite';
import { SessionExpiredDialog } from '../components/SessionExpiredDialog.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

const meta: Meta = {
  title: 'Auth/SessionExpiredDialog',
  render: () => <SessionExpiredDialog open onSignIn={() => {}} />,
};
export default meta;
type Story = StoryObj;

export const LightCalm: Story = lightCalm;
export const LightVivid: Story = lightVivid;
export const DarkCalm: Story = darkCalm;
export const DarkVivid: Story = darkVivid;
