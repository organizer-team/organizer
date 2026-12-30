import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, screen, within } from 'storybook/test';
import { personalSpace } from '../fixtures.ts';
import { CaptureDialog } from '../components/inbox/classify.tsx';
import { InboxItemPanelRoute } from '../components/inbox/InboxItemPanel.tsx';
import { InboxPage } from '../pages/InboxPage.tsx';
import { area, project, uuid } from '../test/para-fixtures.ts';
import {
  docItem,
  eventItem,
  folderNode,
  inboxEntryItem,
  taskItem,
} from '../test/storage-fixtures.ts';
import { storyApi, type Handler } from './mock-api.ts';
import { StoryScreen } from './StoryScreen.tsx';
import { modalA11y } from './a11y.ts';
import { narrowScreen } from './narrow.tsx';
import { darkVivid, lightCalm } from './themes.ts';

// Capture and classify in the Inbox (docs/mockups/inbox, capture-classify PR 12): one story per
// artboard (CCInbox … CCCapture), each in light Calm and dark Vivid.

const S = personalSpace.id;
const page = <T,>(items: T[]) => ({ items, nextCursor: null });
const ENTRY = uuid(8501);
const rows = [
  inboxEntryItem(1, {
    title: 'Call about the gym membership',
    description:
      'Ask whether I can pause it for February.\nContract number is on the card in my wallet.',
    links: [{ id: area(1).id, title: 'Health', kind: 'area' }],
  }),
  inboxEntryItem(2, { title: '', description: 'https://example.com/standing-desk-review' }),
  { ...taskItem(3, { title: 'Renew bike insurance', dueDate: '2027-01-02' }), links: [] },
  { ...eventItem(4, { title: 'Dentist with Maya' }), links: [] },
  { ...docItem(5, { title: 'Ideas for the kitchen shelves' }), links: [] },
];
const routes: Record<string, Handler | unknown> = {
  'GET /api/spaces/:id/inbox': page(rows),
  'GET /api/spaces/:id/counts': { inbox: 5, inboxReady: 3, projects: 2, areas: 1, tasks: 3 },
  'GET /api/spaces/:id/members': { members: [] },
  'GET /api/spaces/:id/folders': {
    folders: [
      folderNode(1, null, 'Recipes'),
      folderNode(2, null, 'House documents'),
      folderNode(3, 2, 'Kitchen'),
    ],
  },
  'GET /api/spaces/:id/projects': page([project(1, { title: 'Move to the new flat' })]),
  'GET /api/spaces/:id/areas': page([area(1, { title: 'Health' }), area(2, { title: 'Money' })]),
  'GET /api/inbox-entries/:id': rows[0],
  'GET /api/inbox-entries/:id/links': {
    home: { type: 'inbox', folderPath: [] },
    projects: [],
    areas: [{ linkId: uuid(9901), position: 'a0', type: 'area', id: area(1).id, title: 'Health' }],
  },
  // a batch Type with one conflict (CCBatchResult): the document was edited meanwhile
  'POST /api/items/kind-batch': ({ body }: { body: unknown }) => ({
    results: (body as { items: { id: string; kind: string }[] }).items.map((e) =>
      e.id === uuid(8005)
        ? { error: 'conflict' }
        : {
            ok: true,
            item: taskItem(0, { id: e.id, title: 'Call about the gym membership', version: 2 }),
            previousKind: 'inbox',
            carried: ['title'],
            warnings: [],
          },
    ),
  }),
};

const inboxAt =
  (url = `/s/${S}/inbox`, extra?: React.ReactNode) =>
  () => (
    <StoryScreen
      path="/s/:spaceId/inbox"
      url={url}
      element={
        <>
          <InboxPage />
          {extra}
        </>
      }
      api={storyApi(routes)}
      childRoutes={[{ path: 'items/:itemId', element: <InboxItemPanelRoute /> }]}
    />
  );

const meta: Meta = { title: 'Inbox/Capture and classify' };
export default meta;
type Story = StoryObj;

const light = (story: Story, params?: Story['parameters']): Story => ({
  ...story,
  globals: lightCalm.globals,
  parameters: params,
});
const dark = (story: Story, params?: Story['parameters']): Story => ({
  ...story,
  globals: darkVivid.globals,
  parameters: params,
});

const selectThree = async (
  canvas: ReturnType<typeof within>,
  userEvent: { click: (el: Element) => Promise<void> },
  names: string[],
) => {
  await userEvent.click(await canvas.findByRole('button', { name: 'Select' }));
  for (const n of names)
    await userEvent.click(canvas.getByRole('checkbox', { name: `Select ${n}` }));
};

/** CCInbox: neutral entries and typed items, Type ▾ and Ready, "File all ready · 3". */
const ccInbox: Story = {
  render: inboxAt(),
  play: async ({ canvas }) => {
    await expect(await canvas.findByRole('button', { name: 'File all ready · 3' })).toBeVisible();
    await expect(
      canvas.getByRole('button', { name: 'Ready: Call about the gym membership' }),
    ).toBeDisabled();
  },
};
/** CCSetType: the Type menu on a neutral entry. */
const ccSetType: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Type of Call about the gym membership' }),
    );
    await screen.findByRole('menu', { name: 'Type' });
  },
};
/** CCEntryPanel: the entry in the side panel, type tabs, Ready disabled. */
const ccEntryPanel: Story = {
  render: inboxAt(`/s/${S}/inbox/items/${ENTRY}`),
  play: async () => {
    const tabs = await screen.findByRole('tablist', { name: 'Type' });
    const panel = tabs.closest<HTMLElement>('[role="dialog"]')!;
    await within(panel).findByText('Choose a type first');
  },
};
/** CCSend: Ready ▾ on a document opens the place picker. */
const ccSend: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Ready: Ideas for the kitchen shelves' }),
    );
    await screen.findByRole('button', { name: /^Kitchen/ });
  },
};
/** CCReadyAll: File all ready with a document, "Same place for all". */
const ccReadyAll: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(await canvas.findByRole('button', { name: 'File all ready · 3' }));
    await screen.findByRole('checkbox', { name: 'Same place for all' });
  },
};
/** CCBatch: the selection bar with Ready N, Type, Link, Delete, ✕. */
const ccBatch: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await selectThree(canvas, userEvent, [
      'https://example.com/standing-desk-review',
      'Renew bike insurance',
      'Dentist with Maya',
    ]);
    await expect(canvas.getByRole('button', { name: 'Ready 2' })).toBeEnabled();
  },
};
/** CCBatchType: the batch Type menu for a mixed selection. */
const ccBatchType: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await selectThree(canvas, userEvent, [
      'Call about the gym membership',
      'Renew bike insurance',
      'Ideas for the kitchen shelves',
    ]);
    await userEvent.click(canvas.getByRole('button', { name: 'Type' }));
    await screen.findByRole('menu', { name: 'Type for 3 items' });
  },
};
/** CCBatchLink: the batch Link dialog. */
const ccBatchLink: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await selectThree(canvas, userEvent, [
      'Call about the gym membership',
      'Renew bike insurance',
      'Ideas for the kitchen shelves',
    ]);
    await userEvent.click(canvas.getByRole('button', { name: 'Link' }));
    await screen.findByRole('dialog', { name: 'Link 3 items to…' });
  },
};
/** CCBatchResult: after a batch Type with one conflict, the failure keeps its reason. */
const ccBatchResult: Story = {
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await selectThree(canvas, userEvent, [
      'Call about the gym membership',
      'Ideas for the kitchen shelves',
    ]);
    await userEvent.click(canvas.getByRole('button', { name: 'Type' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: /^Task/ }));
    await canvas.findByText('Not changed: edited by someone meanwhile');
  },
};
/** CCCapture: New → Capture (N). */
const ccCapture: Story = {
  render: inboxAt(
    `/s/${S}/inbox`,
    <CaptureDialog open spaceName="Home" onSave={() => {}} onClose={() => {}} />,
  ),
  play: async () => {
    await screen.findByRole('dialog', { name: 'Capture' });
  },
};

export const CCInboxLightCalm = light(ccInbox);
export const CCInboxDarkVivid = dark(ccInbox);
export const CCSetTypeLightCalm = light(ccSetType, modalA11y);
export const CCSetTypeDarkVivid = dark(ccSetType, modalA11y);
export const CCEntryPanelLightCalm = light(ccEntryPanel, modalA11y);
export const CCEntryPanelDarkVivid = dark(ccEntryPanel, modalA11y);
export const CCSendLightCalm = light(ccSend, modalA11y);
export const CCSendDarkVivid = dark(ccSend, modalA11y);
export const CCReadyAllLightCalm = light(ccReadyAll, modalA11y);
export const CCReadyAllDarkVivid = dark(ccReadyAll, modalA11y);
export const CCBatchLightCalm = light(ccBatch);
export const CCBatchDarkVivid = dark(ccBatch);
export const CCBatchTypeLightCalm = light(ccBatchType, modalA11y);
export const CCBatchTypeDarkVivid = dark(ccBatchType, modalA11y);
export const CCBatchLinkLightCalm = light(ccBatchLink, modalA11y);
export const CCBatchLinkDarkVivid = dark(ccBatchLink, modalA11y);
export const CCBatchResultLightCalm = light(ccBatchResult);
export const CCBatchResultDarkVivid = dark(ccBatchResult);
export const CCCaptureLightCalm = light(ccCapture, modalA11y);
export const CCCaptureDarkVivid = dark(ccCapture, modalA11y);

// Narrow screens (2026-12-29, ~390 px): two-line rows (Type and Ready in halves on line 2), the
// disabled Ready of an entry without a type, the prefix hint under the capture field and the ⋯ menu
// as a bottom sheet. The story runner does not resize the window, so `matchMedia` answers "narrow"
// for the breakpoint query and the screen is 390 px wide.

const narrowInbox: Story = {
  ...narrowScreen,
  render: inboxAt(),
  play: async ({ canvas }) => {
    const ready = await canvas.findByRole('button', {
      name: 'Ready: Call about the gym membership',
    });
    await expect(ready).toBeDisabled();
    await expect(ready).toHaveAccessibleDescription('Choose a type first');
    await expect(canvas.getByText('/task · /event · /doc')).toHaveAttribute(
      'data-hint-place',
      'below',
    );
  },
};
const narrowRowMenu: Story = {
  ...narrowScreen,
  render: inboxAt(),
  play: async ({ canvas, userEvent }) => {
    await userEvent.click(
      await canvas.findByRole('button', { name: 'Actions for Renew bike insurance' }),
    );
    await screen.findByRole('dialog', { name: 'Actions for Renew bike insurance' });
  },
};
const withGlobals = (
  story: Story,
  globals: Record<string, unknown>,
  params?: Story['parameters'],
) => ({
  ...story,
  globals: { ...story.globals, ...globals },
  parameters: params,
});
export const NarrowInboxLightCalm = withGlobals(narrowInbox, lightCalm.globals);
export const NarrowInboxDarkVivid = withGlobals(narrowInbox, darkVivid.globals);
export const NarrowRowMenuLightCalm = withGlobals(narrowRowMenu, lightCalm.globals, modalA11y);
export const NarrowRowMenuDarkVivid = withGlobals(narrowRowMenu, darkVivid.globals, modalA11y);
