import type { Meta, StoryObj } from '@storybook/react-vite';
import { NoAccessScreen } from '../components/NoAccessScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

const meta: Meta = {
  title: 'Auth/NoAccess',
  render: () => <NoAccessScreen onSignOut={() => {}} />,
};
export default meta;
type Story = StoryObj;

export const LightCalm: Story = lightCalm;
export const LightVivid: Story = lightVivid;
export const DarkCalm: Story = darkCalm;
export const DarkVivid: Story = darkVivid;
