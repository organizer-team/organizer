import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router';
import { SignInScreen } from '../pages/SignInPage.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

const meta: Meta = {
  title: 'Auth/SignIn',
  render: () => (
    <MemoryRouter>
      <SignInScreen onSignIn={() => {}} />
    </MemoryRouter>
  ),
};
export default meta;
type Story = StoryObj;

export const LightCalm: Story = lightCalm;
export const LightVivid: Story = lightVivid;
export const DarkCalm: Story = darkCalm;
export const DarkVivid: Story = darkVivid;
