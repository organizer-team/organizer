import type { Meta, StoryObj } from '@storybook/react-vite';
import { Plus } from 'lucide-react';
import { Button, HeaderAction } from '../components/ui/button.tsx';

const meta: Meta<typeof Button> = {
  title: 'UI/Button',
  component: Button,
  parameters: { layout: 'padded' },
  args: { children: 'Button' },
};
export default meta;
type Story = StoryObj<typeof Button>;

export const Primary: Story = {};
export const Danger: Story = { args: { variant: 'danger', children: 'Delete' } };
export const Secondary: Story = { args: { variant: 'secondary' } };
export const Ghost: Story = { args: { variant: 'ghost' } };
export const Link: Story = { args: { variant: 'link' } };
export const Icon: Story = {
  args: { size: 'icon', 'aria-label': 'Add', children: <Plus aria-hidden="true" /> },
};
export const AllVariants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3 bg-surface p-4">
      <Button>Primary</Button>
      <Button variant="secondary">Secondary</Button>
      <Button variant="ghost">Ghost</Button>
      <Button variant="danger">Danger</Button>
      <Button variant="link">Link</Button>
      <Button size="sm">Small (32)</Button>
      <Button size="sm" variant="secondary">
        Small secondary
      </Button>
      <Button disabled>Disabled</Button>
      <HeaderAction>
        <Plus aria-hidden="true" />
        Header action
      </HeaderAction>
    </div>
  ),
};
