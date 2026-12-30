import type { Meta, StoryObj } from '@storybook/react-vite';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';
import { PROJECTS_PREFS_KEY, ProjectsPage } from '../pages/ContainersPage.tsx';
import { listRoutes, S } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';

const screen =
  (routes: Record<string, unknown> = {}, prefs?: unknown) =>
  () => (
    <StoryScreen
      path="/s/:spaceId/projects"
      url={`/s/${S}/projects`}
      element={<ProjectsPage />}
      api={storyApi(listRoutes(routes))}
      storage={{
        [PROJECTS_PREFS_KEY]: prefs ?? { sort: 'manual', order: 'asc', view: 'detailed' },
      }}
    />
  );

const meta: Meta = { title: 'Lists/Projects' };
export default meta;
type Story = StoryObj;

const detailed: Story = { render: screen() };
const compact: Story = { render: screen({}, { sort: 'deadline', order: 'asc', view: 'compact' }) };
const empty: Story = {
  render: screen({ 'GET /api/spaces/:id/projects': { items: [], nextCursor: null } }),
};
/** One column below 600 px of list width: the left group, the thin divider, the right group. */
const narrow: Story = {
  render: screen(),
  decorators: [
    (Story) => (
      <div style={{ width: 390 }}>
        <Story />
      </div>
    ),
  ],
};
const loading: Story = { render: screen({ 'GET /api/spaces/:id/projects': 'loading' }) };
const failed: Story = { render: screen({ 'GET /api/spaces/:id/projects': 'error' }) };
const completed: Story = {
  render: screen(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: /Completed/ }));
    await canvas.findByText('Tax return 2025');
  },
};

export const DetailedLightCalm: Story = { ...detailed, ...lightCalm };
export const DetailedLightVivid: Story = { ...detailed, ...lightVivid };
export const DetailedDarkCalm: Story = { ...detailed, ...darkCalm };
export const DetailedDarkVivid: Story = { ...detailed, ...darkVivid };
export const CompactLightCalm: Story = { ...compact, ...lightCalm };
export const CompactLightVivid: Story = { ...compact, ...lightVivid };
export const CompactDarkCalm: Story = { ...compact, ...darkCalm };
export const CompactDarkVivid: Story = { ...compact, ...darkVivid };
export const NarrowLightCalm: Story = { ...narrow, ...lightCalm };
export const NarrowDarkCalm: Story = { ...narrow, ...darkCalm };
export const EmptyLightCalm: Story = { ...empty, ...lightCalm };
export const EmptyLightVivid: Story = { ...empty, ...lightVivid };
export const EmptyDarkCalm: Story = { ...empty, ...darkCalm };
export const EmptyDarkVivid: Story = { ...empty, ...darkVivid };
export const LoadingLightCalm: Story = { ...loading, ...lightCalm };
export const LoadingLightVivid: Story = { ...loading, ...lightVivid };
export const LoadingDarkCalm: Story = { ...loading, ...darkCalm };
export const LoadingDarkVivid: Story = { ...loading, ...darkVivid };
export const ErrorLightCalm: Story = { ...failed, ...lightCalm };
export const ErrorLightVivid: Story = { ...failed, ...lightVivid };
export const ErrorDarkCalm: Story = { ...failed, ...darkCalm };
export const ErrorDarkVivid: Story = { ...failed, ...darkVivid };
export const CompletedLightCalm: Story = { ...completed, ...lightCalm };
export const CompletedLightVivid: Story = { ...completed, ...lightVivid };
export const CompletedDarkCalm: Story = { ...completed, ...darkCalm };
export const CompletedDarkVivid: Story = { ...completed, ...darkVivid };
