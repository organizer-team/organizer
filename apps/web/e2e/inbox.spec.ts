import { expect, test } from '@playwright/test';
import { e2eInbox, e2eProject, FAMILY, mockApi, mockOidc, pushStream, signedIn } from './mock.ts';

// The Inbox and the sidebar counts against docs/mockups/inbox and Sidebar.dc.html: capture (New →
// Capture, N), Type ▾ and Ready per kind, File all ready, the row menu, the subtitle and meta lines,
// and the counts after a change.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const NOW = '2026-12-22T15:30:00.000Z';
const ME = '00000000-0000-4000-8000-0000000000aa';
const ANNA = '00000000-0000-4000-8000-0000000000bb';

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.clock.setFixedTime(new Date(NOW));
});

/** The four mockup rows, added 10 min, 1 h, a day and 2 days before now. */
function inboxRows() {
  const [task, doc, event, due] = e2eInbox();
  const at = (ms: number) => new Date(Date.parse(NOW) - ms).toISOString();
  return [
    { ...task, createdAt: at(10 * 60_000), createdBy: ME },
    { ...doc, createdAt: at(60 * 60_000), createdBy: ANNA },
    { ...event, createdAt: at(26 * 3_600_000), createdBy: ANNA },
    { ...due, createdAt: at(50 * 3_600_000), createdBy: ME },
  ];
}

async function openInbox(
  page: import('@playwright/test').Page,
  resources: Record<string, unknown>[] = [],
) {
  const api = await mockApi(page, {
    now: NOW,
    resources,
    inbox: inboxRows(),
    members: [
      { userId: ME, name: 'Alex Morgan', email: 'a@x.test', avatarUrl: null, role: 'owner' },
      { userId: ANNA, name: 'Anna', email: 'n@x.test', avatarUrl: null, role: 'editor' },
    ],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeVisible();
  return api;
}

test('subtitle, row meta and footer as in the mockup', async ({ page }) => {
  await openInbox(page);
  await expect(page.getByText('4 items · 4 ready · newest first')).toBeVisible();
  const list = page.getByRole('region', { name: 'Inbox items' });
  await expect(list.getByText('Task · added 10 min ago by you')).toBeVisible();
  await expect(list.getByText('Document · added 1 h ago by Anna')).toBeVisible();
  await expect(list.getByText('Event · Fri 8 Jan, 15:30 · added yesterday')).toBeVisible();
  await expect(list.getByText('Task · due Tue 22 Dec · added 2 days ago')).toBeVisible();
  // every row: Type ▾ (88 px) and Ready (96 px), always in the same place
  const row = list.getByRole('listitem').filter({ hasText: 'Renew bike insurance' });
  expect((await row.getByRole('button', { name: 'Type: Task, change' }).boundingBox())?.width).toBe(
    88,
  );
  expect((await row.getByRole('button', { name: /^Ready: / }).boundingBox())?.width).toBe(96);
  await expect(page.getByRole('button', { name: 'File all ready · 4' })).toBeVisible();
  await expect(page.getByText(/^Capture first, decide later\./)).toBeVisible();
});

const TODAY = '2026-12-22';

/** New → Capture (N): a neutral entry with that title; then its Type ▾ → `kind`. */
async function captureAndType(page: import('@playwright/test').Page, title: string, kind: string) {
  const dialog = page.getByRole('dialog', { name: 'Capture' });
  await expect(async () => {
    await page.keyboard.press('n');
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expect(dialog.getByText('to Inbox · Family')).toBeVisible();
  await dialog.getByLabel('Title').fill(title);
  await dialog.getByLabel('Title').press('Enter');
  await expect(dialog).toBeHidden();
  const row = page
    .getByRole('region', { name: 'Inbox items' })
    .getByRole('listitem')
    .filter({ hasText: title });
  await expect(row.getByText(/^Inbox entry · /)).toBeVisible();
  await expect(row.getByRole('button', { name: `Ready: ${title}` })).toBeDisabled();
  await row.getByRole('button', { name: `Type of ${title}` }).click();
  await page.getByRole('menuitem', { name: new RegExp(`^${kind}`) }).click();
  await expect(row.getByRole('button', { name: `Ready: ${title}` })).toBeEnabled();
  return row;
}

for (const [kind, home] of [
  ['Task', 'Tasks'],
  ['Event', 'Calendar'],
] as const) {
  test(`capture → Type ${kind} → Ready files it in ${home} at once`, async ({ page }) => {
    const api = await openInbox(page);
    const row = await captureAndType(page, 'Book the van', kind);
    expect(api.writes.find((w) => w.path === '/api/items/kind-batch')).toMatchObject({
      body: { today: TODAY, items: [{ kind: kind.toLowerCase(), baseVersion: 1 }] },
    });
    await row.getByRole('button', { name: 'Ready: Book the van' }).click();
    await expect(page.getByText(`Moved “Book the van” to ${home}`)).toBeVisible();
    await expect(row).toBeHidden();
    expect(api.writes.at(-1)).toMatchObject({
      path: '/api/items/send-batch',
      body: { items: [{ baseVersion: 2 }] },
    });
  });
}

test('capture → Type Document → Ready ▾ asks for the place, then files it', async ({ page }) => {
  const api = await openInbox(page);
  const row = await captureAndType(page, 'Kitchen shelf ideas', 'Document');
  await row.getByRole('button', { name: 'Ready: Kitchen shelf ideas' }).click();
  const picker = page.getByRole('dialog', { name: 'Ready · where does “Kitchen shelf ideas” go?' });
  await expect(picker.getByRole('button', { name: /^Resources/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await picker.getByRole('button', { name: 'Move to Resources' }).click();
  await expect(page.getByText('Moved “Kitchen shelf ideas” to Resources')).toBeVisible();
  expect(api.writes.at(-1)).toMatchObject({
    path: '/api/items/send-batch',
    body: { items: [{ baseVersion: 2 }] },
  });
});

test('quick add saves a neutral entry; "/task" still creates a typed item', async ({ page }) => {
  const api = await openInbox(page);
  const input = page.getByLabel('Capture', { exact: true });
  await expect(input).toHaveAttribute('placeholder', 'Capture anything… Enter saves it as it is');
  await input.fill('Buy stamps');
  await input.press('Enter');
  await expect
    .poll(() => api.writes.find((w) => w.path === '/api/inbox-entries'))
    .toMatchObject({ body: { title: 'Buy stamps' } });
  await expect(page.getByRole('link', { name: 'Buy stamps' })).toBeVisible();
  await input.fill('/task Call the plumber');
  await input.press('Enter');
  await expect
    .poll(() => api.writes.find((w) => w.path === '/api/tasks'))
    .toMatchObject({ body: { title: 'Call the plumber', home: 'inbox' } });
});

test('File all ready with a document: the dialog, then one send-batch for every typed item', async ({
  page,
}) => {
  const folder = {
    entry: 'folder',
    id: '00000000-0000-4000-8000-00000000f001',
    title: 'House documents',
    position: 'a0',
  };
  const api = await openInbox(page, [folder]);
  await page.getByRole('button', { name: 'File all ready · 4' }).click();
  const dialog = page.getByRole('dialog', { name: 'File 4 ready items' });
  await expect(dialog.getByText('2 tasks')).toBeVisible();
  await expect(dialog.getByText('→ Calendar')).toBeVisible();
  await expect(dialog.getByRole('checkbox', { name: 'Same place for all' })).toBeChecked();
  await dialog.getByRole('button', { name: 'Place for all documents: Resources' }).click();
  const picker = page.getByRole('dialog', { name: 'Where do the documents go?' });
  await picker.getByRole('button', { name: /^House documents/ }).click();
  await picker.getByRole('button', { name: 'Choose House documents' }).click();
  await expect(
    dialog.getByRole('button', { name: 'Place for all documents: House documents' }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'File 4 items' }).click();
  await expect(page.getByText('Filed 4 items')).toBeVisible();
  expect(api.writes.at(-1)).toMatchObject({ path: '/api/items/send-batch' });
  expect((api.writes.at(-1)!.body as { items: unknown[] }).items).toHaveLength(4);
  expect((api.writes.at(-1)!.body as { items: { folderId?: string }[] }).items).toContainEqual(
    expect.objectContaining({ id: e2eInbox()[1]!.id, folderId: folder.id }),
  );
  await expect(page.getByText('Inbox is empty — nice')).toBeVisible();
});

test('row menu: Link to…, Link & file, Create project / area, Archive, Delete; Delete has Undo', async ({
  page,
}) => {
  const api = await openInbox(page);
  await page.getByRole('button', { name: 'Actions for Renew bike insurance' }).click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Send to…',
    'Link to…',
    'Create project from this…',
    'Create area from this…',
    'Link & file',
    'Archive',
    'Delete',
  ]);
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByText('Moved “Renew bike insurance” to Trash')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeHidden();
  expect(api.writes.at(-1)).toMatchObject({ method: 'DELETE' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeVisible();
});

test('sidebar counts: shown right of the entries, updated after a capture and on a live change', async ({
  page,
}) => {
  const api = await openInbox(page);
  const nav = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(nav.getByTestId('count-inbox')).toHaveText('4');
  // a count of 0 is hidden
  await expect(nav.getByTestId('count-tasks')).toHaveCount(0);
  await expect(nav.getByTestId('count-projects')).toHaveCount(0);

  const input = page.getByLabel('Capture', { exact: true });
  await input.fill('Buy stamps');
  await input.press('Enter');
  await expect(nav.getByTestId('count-inbox')).toHaveText('5');

  // someone else creates a project: the live stream invalidates the counts
  const p = e2eProject(1, 'Garden shed');
  api.projects.push(p);
  await pushStream(page, { type: 'project.created', id: p.id, spaceId: FAMILY, version: 1 });
  await expect(nav.getByTestId('count-projects')).toHaveText('1');

  // hidden in the rail
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(nav.getByTestId('count-inbox')).toHaveCount(0);
});
