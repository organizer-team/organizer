import type { Meta, StoryObj } from '@storybook/react-vite';
import { screen as page } from 'storybook/test';
import { LinkExistingDialog } from '../components/LinkExistingDialog.tsx';
import { personalSpace } from '../fixtures.ts';
import { taskEntry, uuid } from '../test/para-fixtures.ts';
import { docItem } from '../test/storage-fixtures.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';

const S = personalSpace.id;
const PROJECT_ID = uuid(9101);

const meta: Meta = {
  title: 'Lists/LinkExistingDialog',
};
export default meta;
type Story = StoryObj;

export const LinkTask: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/projects/:id"
      url={`/s/${S}/projects/${PROJECT_ID}`}
      api={storyApi({
        'GET /api/spaces/:id/tasks': {
          items: [
            taskEntry(1, { title: 'Order tiles for kitchen' }),
            taskEntry(2, { title: 'Call electrician' }),
            taskEntry(3, { title: 'Measure cabinets' }),
          ],
          nextCursor: null,
        },
      })}
      element={
        <LinkExistingDialog
          open
          onClose={() => {}}
          spaceId={S}
          kind="task"
          page={{ type: 'project', id: PROJECT_ID }}
          exclude={[]}
        />
      }
    />
  ),
};

export const LinkDocument: Story = {
  render: () => (
    <StoryScreen
      path="/s/:spaceId/projects/:id"
      url={`/s/${S}/projects/${PROJECT_ID}`}
      api={storyApi({
        'GET /api/spaces/:id/documents': {
          items: [
            docItem(1, { title: 'Contractor quotes', home: 'resources' }),
            docItem(2, { title: 'Floorplan measurements', home: 'resources' }),
          ],
          nextCursor: null,
        },
      })}
      element={
        <LinkExistingDialog
          open
          onClose={() => {}}
          spaceId={S}
          kind="document"
          page={{ type: 'project', id: PROJECT_ID }}
          exclude={[]}
        />
      }
    />
  ),
  play: async () => {
    await page.findByRole('option', { name: /Contractor quotes/ });
  },
};
