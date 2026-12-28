import { ApiError } from '@organizer/shared';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, within } from 'storybook/test';
import { personalSpace, sampleSpaces } from '../fixtures.ts';
import { ArchivePage } from '../pages/ArchivePage.tsx';
import { InboxPage } from '../pages/InboxPage.tsx';
import { ResourcesPage } from '../pages/ResourcesPage.tsx';
import { TrashPage } from '../pages/TrashPage.tsx';
import { area, project, uuid } from '../test/para-fixtures.ts';
import {
  archiveEntry,
  docItem,
  eventItem,
  folderEntry,
  folderNode,
  inboxEntryItem,
  itemEntry,
  linkEntry,
  taskItem,
  trashEntry,
} from '../test/storage-fixtures.ts';
import { storyApi, type Handler } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// The storage screens (Inbox, Resources, Archive, Trash) with their dialogs, empty and error states.

const S = personalSpace.id;
const page = <T,>(items: T[]) => ({ items, nextCursor: null });
const tree = [
  folderNode(1, null, 'Travel'),
  folderNode(2, 1, 'Japan'),
  folderNode(3, null, 'Recipes'),
];
const common: Record<string, Handler | unknown> = {
  'GET /api/spaces/:id/folders': { folders: tree },
  'GET /api/spaces/:id/projects': page([project(1, { title: 'Holiday' }), project(2)]),
  'GET /api/spaces/:id/areas': page([area(1, { title: 'Health' })]),
  'GET /api/spaces/:id/members': ({ url }: { url: URL }) =>
    url.searchParams.get('former') === 'true'
      ? { members: [] }
      : {
          members: [
            {
              userId: uuid(77),
              name: 'Sam Lee',
              email: 's@x.test',
              avatarUrl: null,
              role: 'editor',
            },
          ],
        },
  'GET /api/spaces/:id/counts': { inbox: 4, projects: 2, areas: 1, tasks: 3 },
};
const inboxItems = [
  taskItem(1, { title: 'Call the plumber', dueDate: '2026-12-28' }),
  docItem(2, { title: 'Meeting notes' }),
  eventItem(3, { title: 'Dentist' }),
  taskItem(4, { title: 'Renew passport' }),
];
// "Link to…" keeps an item in the Inbox with its chips (PA-02 c4): the first task is linked
const inboxRows = inboxItems.map((i, n) => ({
  ...i,
  links: n === 0 ? [{ id: project(1).id, title: 'Holiday', kind: 'project' }] : [],
}));

const screenAt = (
  kind: 'inbox' | 'resources' | 'archive' | 'trash',
  routes: Record<string, Handler | unknown>,
  opts: { folder?: string; spaceId?: string } = {},
) => {
  const spaceId = opts.spaceId ?? S;
  const element =
    kind === 'inbox' ? (
      <InboxPage />
    ) : kind === 'resources' ? (
      <ResourcesPage />
    ) : kind === 'archive' ? (
      <ArchivePage />
    ) : (
      <TrashPage />
    );
  const path = opts.folder ? '/s/:spaceId/resources/f/:folderId' : `/s/:spaceId/${kind}`;
  const url = opts.folder ? `/s/${spaceId}/resources/f/${opts.folder}` : `/s/${spaceId}/${kind}`;
  return () => (
    <StoryScreen path={path} url={url} element={element} api={storyApi({ ...common, ...routes })} />
  );
};

const meta: Meta = { title: 'Storage/Screens' };
export default meta;
type Story = StoryObj;

const combos = { lightCalm, lightVivid, darkCalm, darkVivid };
const variant = (story: Story, combo: keyof typeof combos): Story => ({
  ...story,
  globals: { ...story.globals, ...combos[combo].globals },
});

const inbox: Story = {
  render: screenAt('inbox', { 'GET /api/spaces/:id/inbox': page(inboxRows) }),
};
/** An inbox entry (capture-classify PR 7): its title, else the first line of its text; no link. */
const inboxWithEntries: Story = {
  render: screenAt('inbox', {
    'GET /api/spaces/:id/inbox': page([
      inboxEntryItem(1, { title: 'Gift ideas for Mia' }),
      inboxEntryItem(2, { text: 'Ask Sam about the lease\nand the deposit' }),
      ...inboxRows,
    ]),
  }),
  play: async ({ canvas }) => {
    await expect(await canvas.findByText('Gift ideas for Mia')).toBeVisible();
    await expect(canvas.getByText('Ask Sam about the lease')).toBeVisible();
  },
};
const inboxEmpty: Story = { render: screenAt('inbox', { 'GET /api/spaces/:id/inbox': page([]) }) };
const inboxError: Story = { render: screenAt('inbox', { 'GET /api/spaces/:id/inbox': 'error' }) };
const inboxViewer: Story = {
  render: screenAt(
    'inbox',
    { 'GET /api/spaces/:id/inbox': page(inboxRows) },
    { spaceId: sampleSpaces[2]!.id },
  ),
};
const inboxSelection: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Select' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Call the plumber' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Dentist' }));
    await canvas.findByText('2 selected');
  },
};
const moveDialog: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Select' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Meeting notes' }));
    await userEvent.click(
      within(canvas.getByRole('toolbar', { name: 'Selection' })).getByRole('button', {
        name: 'Move',
      }),
    );
    await screen.findByRole('dialog', { name: 'Move “Meeting notes” to…' });
    await screen.findByRole('button', { name: 'Japan' });
  },
};
/** Tasks and events have their own homes: Move is disabled while the selection holds no document. */
const moveDisabledForTasks: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Select' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Call the plumber' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Dentist' }));
    const move = () =>
      within(canvas.getByRole('toolbar', { name: 'Selection' })).getByRole('button', {
        name: 'Move',
      });
    await expect(move()).toBeDisabled();
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Meeting notes' }));
    await expect(move()).toBeEnabled();
  },
};
const linkDialog: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Select' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Call the plumber' }));
    await userEvent.click(
      within(canvas.getByRole('toolbar', { name: 'Selection' })).getByRole('button', {
        name: 'Link to…',
      }),
    );
    await screen.findByRole('dialog', { name: 'Link “Call the plumber” to…' });
    await screen.findByRole('button', { name: 'Holiday' });
  },
};

const linkFileDialog: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Select' }));
    await userEvent.click(canvas.getByRole('checkbox', { name: 'Select Call the plumber' }));
    await userEvent.click(
      within(canvas.getByRole('toolbar', { name: 'Selection' })).getByRole('button', {
        name: 'Link & file',
      }),
    );
    await screen.findByRole('dialog', { name: 'Link & file “Call the plumber”' });
    await screen.findByRole('button', { name: 'Holiday' });
  },
};

/** An open Radix menu is modal: axe reports the page behind it (aria-hidden-focus, region). */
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

/** The row's "⋯" menu (Main.dc.html): Link to…, Link & file, Archive, Delete. */
const inboxRowMenu: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Actions for Call the plumber' }),
    );
    await screen.findByRole('menuitem', { name: 'Delete' });
  },
};
/** The capture field's type dropdown "Task ▾" (Task, Document, Event). */
const inboxCaptureType: Story = {
  render: inbox.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Type: Task' }));
    await screen.findByRole('menuitemradio', { name: 'Event' });
  },
};

const resources: Story = {
  render: screenAt('resources', {
    'GET /api/spaces/:id/resources': page([
      folderEntry(tree[0]!, { folderCount: 3, itemCount: 8 }),
      folderEntry(tree[2]!, { itemCount: 12 }),
      itemEntry(docItem(5, { title: 'Packing list' })),
      {
        ...itemEntry(docItem(6, { title: 'Flight notes' })),
        links: [{ id: uuid(2001), title: 'Home', kind: 'area' }],
      },
    ]),
  }),
};
const resourcesFolder: Story = {
  render: screenAt(
    'resources',
    {
      'GET /api/spaces/:id/resources': page([
        itemEntry(docItem(7, { title: 'Tokyo' }), uuid(7002)),
        linkEntry(docItem(8, { title: 'Visa checklist', home: 'resources' }), 1),
      ]),
    },
    { folder: uuid(7002) },
  ),
};
const resourcesEmpty: Story = {
  render: screenAt(
    'resources',
    { 'GET /api/spaces/:id/resources': page([]) },
    { folder: uuid(7001) },
  ),
};
const resourcesMissing: Story = {
  render: screenAt(
    'resources',
    { 'GET /api/spaces/:id/resources': 'not_found' },
    { folder: uuid(7999) },
  ),
};
const newFolder: Story = {
  render: resources.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'New folder' }));
    await screen.findByRole('dialog', { name: 'New folder' });
  },
};

const archive: Story = {
  render: screenAt('archive', {
    'GET /api/spaces/:id/archive': page([
      archiveEntry('project', 6, {
        title: 'Kitchen renovation',
        status: 'completed',
        linkCount: 4,
      }),
      archiveEntry('area', 5, { title: 'Old job', linkCount: 14 }),
      archiveEntry('folder', 4, { title: '2025 taxes' }),
      archiveEntry('document', 3, { title: 'Old plan' }),
      archiveEntry('task', 2, { title: 'Sell the bike', done: true }),
      archiveEntry('event', 1, {
        title: 'Team dinner',
        startsAt: '2026-10-12T17:00:00.000Z',
        allDay: false,
        startDate: null,
      }),
    ]),
  }),
};
const archiveEmpty: Story = {
  render: screenAt('archive', { 'GET /api/spaces/:id/archive': page([]) }),
};
const archiveError: Story = {
  render: screenAt('archive', { 'GET /api/spaces/:id/archive': 'error' }),
};

const trashItems = [
  trashEntry('task', 1, { title: 'Water the plants', deletedBy: uuid(77) }),
  trashEntry('folder', 2, { title: 'Drafts', itemsInside: 4 }),
  trashEntry('document', 3, { title: 'Scratch notes' }),
];
const trash: Story = {
  render: screenAt('trash', { 'GET /api/spaces/:id/trash': page(trashItems) }),
};
const trashEmpty: Story = {
  render: screenAt('trash', { 'GET /api/spaces/:id/trash': page([]) }),
};
const trashError: Story = {
  render: screenAt('trash', { 'GET /api/spaces/:id/trash': 'error' }),
};
const deleteForever: Story = {
  render: trash.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Delete forever Water the plants' }),
    );
    await screen.findByRole('dialog', { name: 'Delete “Water the plants” forever?' });
  },
};
const emptyTrash: Story = {
  render: trash.render,
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Empty trash' }));
    await screen.findByRole('dialog', { name: 'Empty the trash?' });
  },
};
const restoreToInbox: Story = {
  render: screenAt('trash', {
    'GET /api/spaces/:id/trash': page(trashItems),
    'POST /api/tasks/:id/restore': () => {
      throw new ApiError(
        409,
        'parent_trashed',
        { error: 'parent_trashed', folderTitle: 'Drafts' },
        null,
      );
    },
  }),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'Restore Water the plants' }));
    await screen.findByRole('dialog', { name: 'Its folder is in the Trash' });
  },
};
export const InboxLightCalm = variant(inbox, 'lightCalm');
export const InboxLightVivid = variant(inbox, 'lightVivid');
export const InboxDarkCalm = variant(inbox, 'darkCalm');
export const InboxDarkVivid = variant(inbox, 'darkVivid');
export const InboxEntriesLightCalm = variant(inboxWithEntries, 'lightCalm');
export const InboxEntriesDarkVivid = variant(inboxWithEntries, 'darkVivid');
export const InboxEmptyLightCalm = variant(inboxEmpty, 'lightCalm');
export const InboxEmptyLightVivid = variant(inboxEmpty, 'lightVivid');
export const InboxEmptyDarkCalm = variant(inboxEmpty, 'darkCalm');
export const InboxEmptyDarkVivid = variant(inboxEmpty, 'darkVivid');
export const InboxErrorLightCalm = variant(inboxError, 'lightCalm');
export const InboxErrorLightVivid = variant(inboxError, 'lightVivid');
export const InboxErrorDarkCalm = variant(inboxError, 'darkCalm');
export const InboxErrorDarkVivid = variant(inboxError, 'darkVivid');
export const InboxViewerLightCalm = variant(inboxViewer, 'lightCalm');
export const InboxViewerLightVivid = variant(inboxViewer, 'lightVivid');
export const InboxViewerDarkCalm = variant(inboxViewer, 'darkCalm');
export const InboxViewerDarkVivid = variant(inboxViewer, 'darkVivid');
export const InboxSelectionLightCalm = variant(inboxSelection, 'lightCalm');
export const InboxSelectionLightVivid = variant(inboxSelection, 'lightVivid');
export const InboxSelectionDarkCalm = variant(inboxSelection, 'darkCalm');
export const InboxSelectionDarkVivid = variant(inboxSelection, 'darkVivid');
export const InboxRowMenuLightCalm = {
  ...variant(inboxRowMenu, 'lightCalm'),
  parameters: openMenuA11y,
};
export const InboxRowMenuDarkVivid = {
  ...variant(inboxRowMenu, 'darkVivid'),
  parameters: openMenuA11y,
};
export const InboxCaptureTypeLightCalm = {
  ...variant(inboxCaptureType, 'lightCalm'),
  parameters: openMenuA11y,
};
export const InboxCaptureTypeDarkVivid = {
  ...variant(inboxCaptureType, 'darkVivid'),
  parameters: openMenuA11y,
};
export const MoveDialogLightCalm = variant(moveDialog, 'lightCalm');
export const MoveDialogLightVivid = variant(moveDialog, 'lightVivid');
export const MoveDialogDarkCalm = variant(moveDialog, 'darkCalm');
export const MoveDialogDarkVivid = variant(moveDialog, 'darkVivid');
export const MoveDisabledForTasks = variant(moveDisabledForTasks, 'lightCalm');
export const LinkDialogLightCalm = variant(linkDialog, 'lightCalm');
export const LinkDialogLightVivid = variant(linkDialog, 'lightVivid');
export const LinkDialogDarkCalm = variant(linkDialog, 'darkCalm');
export const LinkDialogDarkVivid = variant(linkDialog, 'darkVivid');
export const LinkFileDialogLightCalm = variant(linkFileDialog, 'lightCalm');
export const LinkFileDialogLightVivid = variant(linkFileDialog, 'lightVivid');
export const LinkFileDialogDarkCalm = variant(linkFileDialog, 'darkCalm');
export const LinkFileDialogDarkVivid = variant(linkFileDialog, 'darkVivid');
export const ResourcesLightCalm = variant(resources, 'lightCalm');
export const ResourcesLightVivid = variant(resources, 'lightVivid');
export const ResourcesDarkCalm = variant(resources, 'darkCalm');
export const ResourcesDarkVivid = variant(resources, 'darkVivid');
export const ResourcesFolderLightCalm = variant(resourcesFolder, 'lightCalm');
export const ResourcesFolderLightVivid = variant(resourcesFolder, 'lightVivid');
export const ResourcesFolderDarkCalm = variant(resourcesFolder, 'darkCalm');
export const ResourcesFolderDarkVivid = variant(resourcesFolder, 'darkVivid');
export const ResourcesEmptyLightCalm = variant(resourcesEmpty, 'lightCalm');
export const ResourcesEmptyLightVivid = variant(resourcesEmpty, 'lightVivid');
export const ResourcesEmptyDarkCalm = variant(resourcesEmpty, 'darkCalm');
export const ResourcesEmptyDarkVivid = variant(resourcesEmpty, 'darkVivid');
export const ResourcesMissingLightCalm = variant(resourcesMissing, 'lightCalm');
export const ResourcesMissingLightVivid = variant(resourcesMissing, 'lightVivid');
export const ResourcesMissingDarkCalm = variant(resourcesMissing, 'darkCalm');
export const ResourcesMissingDarkVivid = variant(resourcesMissing, 'darkVivid');
export const NewFolderLightCalm = variant(newFolder, 'lightCalm');
export const NewFolderLightVivid = variant(newFolder, 'lightVivid');
export const NewFolderDarkCalm = variant(newFolder, 'darkCalm');
export const NewFolderDarkVivid = variant(newFolder, 'darkVivid');
export const ArchiveLightCalm = variant(archive, 'lightCalm');
export const ArchiveLightVivid = variant(archive, 'lightVivid');
export const ArchiveDarkCalm = variant(archive, 'darkCalm');
export const ArchiveDarkVivid = variant(archive, 'darkVivid');
export const ArchiveEmptyLightCalm = variant(archiveEmpty, 'lightCalm');
export const ArchiveEmptyLightVivid = variant(archiveEmpty, 'lightVivid');
export const ArchiveEmptyDarkCalm = variant(archiveEmpty, 'darkCalm');
export const ArchiveEmptyDarkVivid = variant(archiveEmpty, 'darkVivid');
export const ArchiveErrorLightCalm = variant(archiveError, 'lightCalm');
export const ArchiveErrorLightVivid = variant(archiveError, 'lightVivid');
export const ArchiveErrorDarkCalm = variant(archiveError, 'darkCalm');
export const ArchiveErrorDarkVivid = variant(archiveError, 'darkVivid');
export const TrashLightCalm = variant(trash, 'lightCalm');
export const TrashLightVivid = variant(trash, 'lightVivid');
export const TrashDarkCalm = variant(trash, 'darkCalm');
export const TrashDarkVivid = variant(trash, 'darkVivid');
export const TrashEmptyLightCalm = variant(trashEmpty, 'lightCalm');
export const TrashEmptyLightVivid = variant(trashEmpty, 'lightVivid');
export const TrashEmptyDarkCalm = variant(trashEmpty, 'darkCalm');
export const TrashEmptyDarkVivid = variant(trashEmpty, 'darkVivid');
export const TrashErrorLightCalm = variant(trashError, 'lightCalm');
export const TrashErrorLightVivid = variant(trashError, 'lightVivid');
export const TrashErrorDarkCalm = variant(trashError, 'darkCalm');
export const TrashErrorDarkVivid = variant(trashError, 'darkVivid');
export const DeleteForeverLightCalm = variant(deleteForever, 'lightCalm');
export const DeleteForeverLightVivid = variant(deleteForever, 'lightVivid');
export const DeleteForeverDarkCalm = variant(deleteForever, 'darkCalm');
export const DeleteForeverDarkVivid = variant(deleteForever, 'darkVivid');
export const EmptyTrashLightCalm = variant(emptyTrash, 'lightCalm');
export const EmptyTrashLightVivid = variant(emptyTrash, 'lightVivid');
export const EmptyTrashDarkCalm = variant(emptyTrash, 'darkCalm');
export const EmptyTrashDarkVivid = variant(emptyTrash, 'darkVivid');
export const RestoreToInboxLightCalm = variant(restoreToInbox, 'lightCalm');
export const RestoreToInboxLightVivid = variant(restoreToInbox, 'lightVivid');
export const RestoreToInboxDarkCalm = variant(restoreToInbox, 'darkCalm');
export const RestoreToInboxDarkVivid = variant(restoreToInbox, 'darkVivid');
