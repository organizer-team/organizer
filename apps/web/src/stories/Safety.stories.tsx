import type { Meta, StoryObj } from '@storybook/react-vite';
import { personalSpace } from '../fixtures.ts';
import { MissingEmailScreen } from '../components/MissingEmailScreen.tsx';
import { RouteErrorScreen } from '../components/RouteError.tsx';
import { DescriptionField, TitleField } from '../components/task/TaskPanel.tsx';
import { AreaPage, ProjectPage } from '../pages/ContainerPage.tsx';
import { ResourcesPage } from '../pages/ResourcesPage.tsx';
import { uuid } from '../test/para-fixtures.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// Pre-deploy safety screens (2026-12-25): the missing-email screen (ON-02 c2), the route error
// boundary, a project / area / folder that cannot be shown, and a panel field whose save failed.

const S = personalSpace.id;
const ID = uuid(1999);

const resolveAs = (status: string, type = 'project') => ({
  'POST /api/items/resolve': {
    items: [
      status === 'trashed' || status === 'archived'
        ? { id: ID, status, type, title: 'Old', spaceId: S }
        : { id: ID, status },
    ],
  },
});

const missingEmail: StoryObj = {
  render: () => (
    <StoryScreen path="/" url="/" element={<MissingEmailScreen />} api={storyApi({})} bare />
  ),
};
const routeError: StoryObj = {
  render: () => (
    <StoryScreen
      path="/"
      url="/"
      element={<RouteErrorScreen onReload={() => {}} />}
      api={storyApi({})}
    />
  ),
};
const projectNotFound: StoryObj = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/projects/:id"
      url={`/s/${S}/projects/${ID}`}
      element={<ProjectPage />}
      api={storyApi({
        'GET /api/projects/:id': 'not_found',
        'GET /api/projects/:id/links': 'not_found',
        ...resolveAs('purged'),
      })}
    />
  ),
};
const areaNoAccess: StoryObj = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/areas/:id"
      url={`/s/${S}/areas/${ID}`}
      element={<AreaPage />}
      api={storyApi({
        'GET /api/areas/:id': 'not_found',
        'GET /api/areas/:id/links': 'not_found',
        ...resolveAs('no_access'),
      })}
    />
  ),
};
const folderInTrash: StoryObj = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/resources/f/:folderId"
      url={`/s/${S}/resources/f/${ID}`}
      element={<ResourcesPage />}
      api={storyApi({
        'GET /api/spaces/:id/resources': 'not_found',
        'GET /api/spaces/:id/folders': { folders: [] },
        ...resolveAs('trashed', 'folder'),
      })}
    />
  ),
  play: async ({ canvas }) => {
    await canvas.findByRole('link', { name: 'Open in trash' });
  },
};
const fieldsNotSaved: StoryObj = {
  render: () => (
    <main className="flex min-h-dvh max-w-md flex-col gap-4 bg-surface p-6 text-ink">
      <TitleField
        task={{ title: 'Book flights', version: 3 }}
        readOnly={false}
        changedBy={() => 'Sam Lee'}
        onSave={async () => null}
      />
      <DescriptionField
        task={{ description: '', version: 3 }}
        readOnly={false}
        changedBy={() => 'Sam Lee'}
        latest={() => ({ description: 'Their text', version: 4 })}
        onSave={async () => null}
      />
    </main>
  ),
  play: async ({ canvas, userEvent }) => {
    await userEvent.type(canvas.getByLabelText('Title'), ' to Rome');
    await userEvent.type(canvas.getByLabelText('Description'), 'Window seats, please');
    await userEvent.tab();
    await canvas.findByRole('button', { name: 'Retry saving the title' });
    await canvas.findByRole('button', { name: 'Retry saving the description' });
  },
};

const meta: Meta = { title: 'Safety/Screens' };
export default meta;
type Story = StoryObj;

export const MissingEmailLightCalm: Story = { ...missingEmail, ...lightCalm };
export const MissingEmailLightVivid: Story = { ...missingEmail, ...lightVivid };
export const MissingEmailDarkCalm: Story = { ...missingEmail, ...darkCalm };
export const MissingEmailDarkVivid: Story = { ...missingEmail, ...darkVivid };
export const RouteErrorLightCalm: Story = { ...routeError, ...lightCalm };
export const RouteErrorLightVivid: Story = { ...routeError, ...lightVivid };
export const RouteErrorDarkCalm: Story = { ...routeError, ...darkCalm };
export const RouteErrorDarkVivid: Story = { ...routeError, ...darkVivid };
export const ProjectNotFoundLightCalm: Story = { ...projectNotFound, ...lightCalm };
export const ProjectNotFoundLightVivid: Story = { ...projectNotFound, ...lightVivid };
export const ProjectNotFoundDarkCalm: Story = { ...projectNotFound, ...darkCalm };
export const ProjectNotFoundDarkVivid: Story = { ...projectNotFound, ...darkVivid };
export const AreaNoAccessLightCalm: Story = { ...areaNoAccess, ...lightCalm };
export const AreaNoAccessLightVivid: Story = { ...areaNoAccess, ...lightVivid };
export const AreaNoAccessDarkCalm: Story = { ...areaNoAccess, ...darkCalm };
export const AreaNoAccessDarkVivid: Story = { ...areaNoAccess, ...darkVivid };
export const FolderInTrashLightCalm: Story = { ...folderInTrash, ...lightCalm };
export const FolderInTrashLightVivid: Story = { ...folderInTrash, ...lightVivid };
export const FolderInTrashDarkCalm: Story = { ...folderInTrash, ...darkCalm };
export const FolderInTrashDarkVivid: Story = { ...folderInTrash, ...darkVivid };
export const FieldsNotSavedLightCalm: Story = { ...fieldsNotSaved, ...lightCalm };
export const FieldsNotSavedLightVivid: Story = { ...fieldsNotSaved, ...lightVivid };
export const FieldsNotSavedDarkCalm: Story = { ...fieldsNotSaved, ...darkCalm };
export const FieldsNotSavedDarkVivid: Story = { ...fieldsNotSaved, ...darkVivid };
