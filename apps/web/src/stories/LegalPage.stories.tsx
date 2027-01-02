import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router';
import { LegalPage } from '../pages/LegalPage.tsx';

const meta: Meta = {
  title: 'Auth/Legal pages',
  decorators: [
    (Story) => (
      <MemoryRouter>
        <Story />
      </MemoryRouter>
    ),
  ],
};
export default meta;
type Story = StoryObj;

export const TermsOfService: Story = {
  render: () => <LegalPage title="Terms of Service" />,
};

export const PrivacyPolicy: Story = {
  render: () => <LegalPage title="Privacy Policy" />,
};
