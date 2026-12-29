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
/** Right-aligned counts of Inbox, Projects, Areas and Tasks (Sidebar.dc.html); hidden in the rail. */
export const WithCounts: Story = {
  args: { counts: { inbox: 4, inboxReady: 0, projects: 4, areas: 5, tasks: 8 } },
};
export const RailWithCounts: Story = {
  args: { collapsed: true, counts: { inbox: 4, inboxReady: 0, projects: 4, areas: 5, tasks: 8 } },
};
export const CollapsedRail: Story = { args: { collapsed: true } };
export const ActiveSpaceEntry: Story = { parameters: { path: at('projects') } };
export const ActiveViewsEntry: Story = { parameters: { path: at('calendar') } };
export const ActiveStorageEntry: Story = { parameters: { path: at('trash') } };
export const RailActiveStorageEntry: Story = {
  args: { collapsed: true },
  parameters: { path: at('archive') },
};

const noop = () => {};

/**
 * The open menu is modal (Radix): the page behind it is aria-hidden while focus stays in the menu,
 * which axe reports as aria-hidden-focus for the sidebar behind it; only that rule is off here.
 */
const openMenuA11y = {
  a11y: {
    config: {
      rules: [
        { id: 'region', enabled: false },
        { id: 'aria-hidden-focus', enabled: false },
      ],
    },
  },
};

/** The New menu (WAdd.dc.html): six entries with descriptions and their letters. */
export const NewMenu: Story = {
  parameters: openMenuA11y,
  args: {
    onNewTask: noop,
    onNewDocument: noop,
    onNewEvent: noop,
    onNewProject: noop,
    onNewArea: noop,
    onNewFolder: noop,
  },
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'New' }));
  },
};

/** A viewer: every entry is disabled. */
export const NewMenuViewer: Story = {
  parameters: openMenuA11y,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(canvas.getByRole('button', { name: 'New' }));
  },
};
