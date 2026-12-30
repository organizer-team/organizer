import { BLOCKNOTE_FRAGMENT } from '@organizer/editor/schema';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { screen } from 'storybook/test';
import * as Y from 'yjs';
import { fakeCollabConnector, type FakeProvider } from '../collab/fake-provider.ts';
import { personalSpace, sampleMe, sampleSpaces } from '../fixtures.ts';
import { DocumentPage } from '../pages/DocumentPage.tsx';
import { uuid } from '../test/para-fixtures.ts';
import { storyApi } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { darkCalm, darkVivid, lightCalm, lightVivid } from './themes.ts';

// The document page (plan section 5, step 6): editing, viewer, offline, not found, the slash menu,
// version history, a version's preview and the disabled restore. The co-editing server is a fake
// provider (no network).

const ts = '2026-12-01T10:00:00.000Z';
const DOC = uuid(8001);

const doc = (spaceId: string, over: object = {}) => ({
  id: DOC,
  spaceId,
  version: 5,
  createdAt: ts,
  updatedAt: ts,
  createdBy: sampleMe.id,
  updatedBy: sampleMe.id,
  archivedAt: null,
  archivedBy: null,
  home: 'resources',
  folderId: null,
  title: 'Trip notes',
  description: '',
  position: 'a0',
  ...over,
});

const members = {
  members: [
    {
      userId: sampleMe.id,
      name: 'Alex Morgan',
      email: 'alex@example.com',
      avatarUrl: null,
      role: 'owner',
    },
    {
      userId: uuid(77),
      name: 'Sam Lee',
      email: 'sam@example.com',
      avatarUrl: null,
      role: 'editor',
    },
  ],
};

const revisions = {
  items: [
    {
      version: 5,
      authorIds: [uuid(77)],
      changedFields: ['content'],
      createdAt: '2026-12-05T10:00:00.000Z',
      kind: 'checkpoint',
      entityKind: 'document',
      manual: true,
    },
    {
      version: 4,
      authorIds: [sampleMe.id],
      changedFields: ['title'],
      createdAt: '2026-12-04T09:00:00.000Z',
      kind: 'edit',
      entityKind: 'document',
    },
    {
      version: 3,
      authorIds: [sampleMe.id, uuid(77)],
      changedFields: ['content'],
      createdAt: '2026-12-03T18:30:00.000Z',
      kind: 'checkpoint',
      entityKind: 'document',
    },
  ],
  nextCursor: 'more',
};

const paragraph = (text: string) => ({
  id: `p-${text.length}`,
  type: 'paragraph',
  props: {},
  content: [{ type: 'text', text, styles: {} }],
  children: [],
});

/** One paragraph block in the Y.Doc (the ProseMirror shape BlockNote binds to). */
function seed(p: FakeProvider, lines: string[]) {
  const fragment = p.config.document.getXmlFragment(BLOCKNOTE_FRAGMENT);
  p.config.document.transact(() => {
    const group = new Y.XmlElement('blockGroup');
    fragment.insert(0, [group]);
    lines.forEach((line, i) => {
      const container = new Y.XmlElement('blockContainer');
      container.setAttribute('id', `b${i}`);
      const para = new Y.XmlElement('paragraph');
      para.insert(0, [new Y.XmlText(line)]);
      container.insert(0, [para]);
      group.insert(i, [container]);
    });
  });
}

const text = [
  'Flights booked for the 14th; the hotel is near the old town.',
  'Ask Sam about the train passes and the museum tickets.',
];

function page(opts: {
  spaceId?: string;
  missing?: boolean;
  offline?: boolean;
  peers?: boolean;
  empty?: boolean;
  readonly?: boolean;
}) {
  const spaceId = opts.spaceId ?? personalSpace.id;
  const { connector } = fakeCollabConnector({
    session: opts.offline ? { isOnline: () => false } : {},
    onCreate: (p) => {
      if (!opts.empty) seed(p, text);
      if (opts.offline) {
        p.drop();
        return;
      }
      void p.open(opts.readonly ? 'readonly' : 'read-write').then(() => {
        if (opts.peers) p.addPeer(42, { id: uuid(77), name: 'Sam Lee' });
      });
    },
  });
  return () => (
    <StoryScreen
      path="/s/:spaceId/documents/:id"
      url={`/s/${spaceId}/documents/${DOC}`}
      state={{ from: { path: `/s/${spaceId}/projects/p1`, label: 'Holiday' } }}
      element={<DocumentPage />}
      collab={connector}
      api={storyApi({
        'GET /api/documents/:id': opts.missing ? 'not_found' : doc(spaceId),
        'GET /api/documents/:id/links': {
          home: { type: 'resources', folderPath: [] },
          projects: [
            {
              linkId: uuid(7001),
              position: 'a0',
              id: uuid(9001),
              title: 'Holiday',
              type: 'project',
              status: 'active',
              archived: false,
            },
          ],
          areas: [],
        },
        'GET /api/spaces/:id/members': ({ url }: { url: URL }) =>
          url.searchParams.get('former') === 'true' ? { members: [] } : members,
        'GET /api/documents/:id/revisions': revisions,
        'GET /api/documents/:id/revisions/:version/content': ({
          params,
        }: {
          params: Record<string, string>;
        }) => ({
          version: Number(params.version),
          content: [paragraph('Flights: still to book.'), paragraph('Hotel: two options.')],
        }),
        'POST /api/items/resolve': { items: [{ id: DOC, status: 'purged' }] },
      })}
    />
  );
}

const meta: Meta = { title: 'Documents/Document page' };
export default meta;
type Story = StoryObj;

const wide = { globals: { viewport: { value: 'w1440', isRotated: false } } };

const openHistory: Story['play'] = async ({ canvas, userEvent }) => {
  await userEvent.click(await canvas.findByRole('button', { name: 'Actions for Trip notes' }));
  await userEvent.click(await screen.findByRole('menuitem', { name: 'Version history' }));
  await canvas.findByRole('complementary', { name: 'Version history' });
};

const editing: Story = { render: page({ peers: true }), ...wide };
const viewer: Story = {
  render: page({ spaceId: sampleSpaces[2]!.id, readonly: true }),
  ...wide,
};
const offline: Story = { render: page({ offline: true }), ...wide };
// a phone (2026-12-30): the compact header row (chips, status dot, ⋯; History in ⋯) and the text
// edge with the icon in the inner gutter
const narrow: Story = {
  render: page({}),
  globals: { viewport: { value: 'w390', isRotated: false } },
};
const notFound: Story = { render: page({ missing: true }), ...wide };
const slashMenu: Story = {
  render: page({ empty: true }),
  ...wide,
  play: async ({ canvas, userEvent }) => {
    await canvas.findByRole('status', { name: 'Connection: Connected' });
    const target = canvas
      .getByTestId('document-editor')
      .querySelector<HTMLElement>('[contenteditable="true"]')!;
    await userEvent.click(target);
    await userEvent.keyboard('/');
    await screen.findByText('Heading 1', {}, { timeout: 5000 });
  },
};
const history: Story = { render: page({}), ...wide, play: openHistory };
const preview: Story = {
  render: page({}),
  ...wide,
  play: async (ctx) => {
    await openHistory(ctx);
    const rows = await ctx.canvas.findAllByRole('button', { name: /2026/ });
    await ctx.userEvent.click(rows[2]!);
    await ctx.canvas.findByText('Flights: still to book.', {}, { timeout: 5000 });
  },
};
const restoreDisabled: Story = {
  render: page({ peers: true }),
  ...wide,
  play: async (ctx) => {
    await openHistory(ctx);
    const rows = await ctx.canvas.findAllByRole('button', { name: /2026/ });
    await ctx.userEvent.click(rows[1]!);
    await ctx.canvas.findByText(/Others are editing/);
  },
};

const restoreConfirm: Story = {
  render: page({}),
  ...wide,
  play: async (ctx) => {
    await openHistory(ctx);
    const rows = await ctx.canvas.findAllByRole('button', { name: /2026/ });
    await ctx.userEvent.click(rows[2]!);
    await ctx.userEvent.click(
      await ctx.canvas.findByRole('button', { name: 'Restore this version' }),
    );
    await screen.findByRole('dialog', { name: 'Restore this version?' });
  },
};

const combos = { lightCalm, lightVivid, darkCalm, darkVivid };
const variant = (story: Story, combo: keyof typeof combos): Story => ({
  ...story,
  globals: { ...story.globals, ...combos[combo].globals },
});

export const EditingLightCalm = variant(editing, 'lightCalm');
export const EditingLightVivid = variant(editing, 'lightVivid');
export const EditingDarkCalm = variant(editing, 'darkCalm');
export const EditingDarkVivid = variant(editing, 'darkVivid');
export const ViewerLightCalm = variant(viewer, 'lightCalm');
export const ViewerLightVivid = variant(viewer, 'lightVivid');
export const ViewerDarkCalm = variant(viewer, 'darkCalm');
export const ViewerDarkVivid = variant(viewer, 'darkVivid');
export const OfflineLightCalm = variant(offline, 'lightCalm');
export const OfflineLightVivid = variant(offline, 'lightVivid');
export const OfflineDarkCalm = variant(offline, 'darkCalm');
export const OfflineDarkVivid = variant(offline, 'darkVivid');
export const NarrowLightCalm = variant(narrow, 'lightCalm');
export const NarrowLightVivid = variant(narrow, 'lightVivid');
export const NarrowDarkCalm = variant(narrow, 'darkCalm');
export const NarrowDarkVivid = variant(narrow, 'darkVivid');
export const NotFoundLightCalm = variant(notFound, 'lightCalm');
export const NotFoundLightVivid = variant(notFound, 'lightVivid');
export const NotFoundDarkCalm = variant(notFound, 'darkCalm');
export const NotFoundDarkVivid = variant(notFound, 'darkVivid');
export const SlashMenuLightCalm = variant(slashMenu, 'lightCalm');
export const SlashMenuLightVivid = variant(slashMenu, 'lightVivid');
export const SlashMenuDarkCalm = variant(slashMenu, 'darkCalm');
export const SlashMenuDarkVivid = variant(slashMenu, 'darkVivid');
export const HistoryLightCalm = variant(history, 'lightCalm');
export const HistoryLightVivid = variant(history, 'lightVivid');
export const HistoryDarkCalm = variant(history, 'darkCalm');
export const HistoryDarkVivid = variant(history, 'darkVivid');
export const PreviewLightCalm = variant(preview, 'lightCalm');
export const PreviewLightVivid = variant(preview, 'lightVivid');
export const PreviewDarkCalm = variant(preview, 'darkCalm');
export const PreviewDarkVivid = variant(preview, 'darkVivid');
export const RestoreDisabledLightCalm = variant(restoreDisabled, 'lightCalm');
export const RestoreDisabledLightVivid = variant(restoreDisabled, 'lightVivid');
export const RestoreDisabledDarkCalm = variant(restoreDisabled, 'darkCalm');
export const RestoreDisabledDarkVivid = variant(restoreDisabled, 'darkVivid');
export const RestoreConfirmLightCalm = variant(restoreConfirm, 'lightCalm');
export const RestoreConfirmLightVivid = variant(restoreConfirm, 'lightVivid');
export const RestoreConfirmDarkCalm = variant(restoreConfirm, 'darkCalm');
export const RestoreConfirmDarkVivid = variant(restoreConfirm, 'darkVivid');
