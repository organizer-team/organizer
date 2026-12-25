import type { Meta, StoryObj } from '@storybook/react-vite';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';
import { AreasPage } from '../pages/ContainersPage.tsx';
import { AreaPage, ProjectPage } from '../pages/ContainerPage.tsx';
import { listRoutes, S, sampleAreas, sampleProjects } from './list-data.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';

const meta: Meta = { title: 'Lists/Areas and pages' };
export default meta;
type Story = StoryObj;

const areas: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/areas"
      url={`/s/${S}/areas`}
      element={<AreasPage />}
      api={storyApi(listRoutes())}
    />
  ),
};
const areaPage: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/areas/:id"
      url={`/s/${S}/areas/${sampleAreas[0]!.id}`}
      element={<AreaPage />}
      api={storyApi(listRoutes())}
    />
  ),
};
const projectPage: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/projects/:id"
      url={`/s/${S}/projects/${sampleProjects[0]!.id}`}
      element={<ProjectPage />}
      api={storyApi(listRoutes())}
    />
  ),
};

export const AreasLightCalm: Story = { ...areas, ...lightCalm };
export const AreasLightVivid: Story = { ...areas, ...lightVivid };
export const AreasDarkCalm: Story = { ...areas, ...darkCalm };
export const AreasDarkVivid: Story = { ...areas, ...darkVivid };
export const AreaPageLightCalm: Story = { ...areaPage, ...lightCalm };
export const AreaPageLightVivid: Story = { ...areaPage, ...lightVivid };
export const AreaPageDarkCalm: Story = { ...areaPage, ...darkCalm };
export const AreaPageDarkVivid: Story = { ...areaPage, ...darkVivid };
export const ProjectPageLightCalm: Story = { ...projectPage, ...lightCalm };
export const ProjectPageLightVivid: Story = { ...projectPage, ...lightVivid };
export const ProjectPageDarkCalm: Story = { ...projectPage, ...darkCalm };
export const ProjectPageDarkVivid: Story = { ...projectPage, ...darkVivid };
