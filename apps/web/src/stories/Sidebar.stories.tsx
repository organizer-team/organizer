import type { Meta, StoryObj } from '@storybook/react-vite';
import { MemoryRouter } from 'react-router';
import { Sidebar } from '../components/Sidebar.tsx';
import { sampleMe, sampleSpaces } from '../fixtures.ts';

const space = sampleSpaces[1]!;

const at = (path: string) => `/s/${space.id}/${path}`;

const meta: Meta<typeof Sidebar> = {
  title: 'Shell/Sidebar',
  component: Sidebar,
  args: {
    spaceId: space.id,
    onToggleCollapse: () => {},
    spaces: sampleSpaces,
    user: { name: sampleMe.displayName, email: sampleMe.email, avatarUrl: null },
  },
  decorators: [
    (Story, { parameters }) => (
      <MemoryRouter initialEntries={[(parameters.path as string | undefined) ?? at('inbox')]}>
        <div className="h-dvh">
          <Story />
        </div>
      </MemoryRouter>
    ),
  ],
};
export default meta;
type Story = StoryObj<typeof Sidebar>;

export const Expanded: Story = {};
export const CollapsedRail: Story = { args: { collapsed: true } };
export const ActiveSpaceEntry: Story = { parameters: { path: at('projects') } };
export const ActiveViewsEntry: Story = { parameters: { path: at('calendar') } };
export const ActiveStorageEntry: Story = { parameters: { path: at('trash') } };
export const RailActiveStorageEntry: Story = {
  args: { collapsed: true },
  parameters: { path: at('archive') },
};
