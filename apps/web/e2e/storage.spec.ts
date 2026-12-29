import { expect, test } from '@playwright/test';
import { e2eProject, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';
import { mockStorage, storageDoc, storageFolder, storageTask } from './storage-mock.ts';

// The storage screens (plan section 5, step 7, phase 1): Inbox triage with the keyboard, moving a
// document between folders, delete and restore from the Trash; mocked API (e2e/storage-mock.ts).
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

test('triage three Inbox items with the keyboard (link & file, move, archive) and Undo', async ({
  page,
}) => {
  const garden = e2eProject(1, 'Garden');
  await mockApi(page, { projects: [garden] });
  const travel = storageFolder(1, 'Travel');
  const api = await mockStorage(page, {
    titles: { [garden.id]: 'Garden' },
    items: [
      storageTask(1, 'Buy seeds'),
      storageDoc(2, 'Book hotel'),
      storageTask(3, 'Old receipt'),
    ],
    folders: [travel],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  const list = page.getByRole('region', { name: 'Inbox items' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  // the keys act only for editors: wait until the role is known (the editor's Select button)
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toBeVisible();

  // 1. Link & file the task "Buy seeds" with the Garden project (Shift+L): linked and sent to Tasks
  await page.keyboard.press('j');
  await expect(list.getByRole('link', { name: 'Buy seeds' })).toBeFocused();
  await page.keyboard.press('Shift+L');
  await page
    .getByRole('dialog', { name: 'Link & file “Buy seeds”' })
    .getByRole('button', { name: 'Garden' })
    .click();
  await expect(page.getByText('Linked and filed “Buy seeds” (Garden)')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(2);

  // 2. Move the document "Book hotel" to the Travel folder
  await page.keyboard.press('j');
  await expect(list.getByRole('link', { name: 'Book hotel' })).toBeFocused();
  await page.keyboard.press('m');
  await page
    .getByRole('dialog', { name: 'Move “Book hotel” to…' })
    .getByRole('button', { name: 'Travel' })
    .click();
  await expect(page.getByText('Moved “Book hotel” to Travel')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(1);

  // 3. Archive "Old receipt", then Undo brings it back
  await page.keyboard.press('j');
  await expect(list.getByRole('link', { name: 'Old receipt' })).toBeFocused();
  await page.keyboard.press('e');
  await expect(page.getByText('Archived “Old receipt”')).toBeVisible();
  await expect(page.getByText('Inbox is empty — nice')).toBeVisible();
  await page
    .locator('[data-tone="info"]')
    .filter({ hasText: 'Archived “Old receipt”' })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(list.getByRole('link', { name: 'Old receipt' })).toBeVisible();

  expect(api.items.find((i) => i.title === 'Buy seeds')).toMatchObject({ home: 'tasks' });
  expect(api.links).toHaveLength(1);
  expect(api.items.find((i) => i.title === 'Book hotel')).toMatchObject({ folderId: travel.id });
  expect(api.items.find((i) => i.title === 'Old receipt')).toMatchObject({ archivedAt: null });
});

test('Inbox: Select → two documents → Move with M; Esc leaves selection mode', async ({ page }) => {
  await mockApi(page);
  const travel = storageFolder(1, 'Travel');
  const api = await mockStorage(page, {
    items: [storageDoc(1, 'Buy seeds'), storageDoc(2, 'Book hotel'), storageTask(3, 'Old receipt')],
    folders: [travel],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  const list = page.getByRole('region', { name: 'Inbox items' });
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list.getByRole('checkbox')).toHaveCount(0);
  // Move to… is in the row menu of a document only (tasks have no folder)
  await page.getByRole('button', { name: 'Actions for Old receipt' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move to…' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Actions for Book hotel' }).click();
  await expect(page.getByRole('menuitem', { name: 'Move to…' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Select' }).click();
  await list.getByRole('checkbox', { name: 'Select Buy seeds' }).check();
  await list.getByRole('checkbox', { name: 'Select Book hotel' }).check();
  const bar = page.getByRole('toolbar', { name: 'Selection' });
  await expect(bar.getByText('2 selected')).toBeVisible();
  // the selection bar has Ready, Type, Link, Delete; Move stays on the M key
  await page.keyboard.press('m');
  await page
    .getByRole('dialog', { name: 'Move 2 items to…' })
    .getByRole('button', { name: 'Travel' })
    .click();
  await expect(page.getByText('Moved 2 items to Travel')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(1);
  expect(api.items.find((i) => i.title === 'Buy seeds')).toMatchObject({ folderId: travel.id });
  expect(api.items.find((i) => i.title === 'Book hotel')).toMatchObject({ folderId: travel.id });

  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await expect(list.getByRole('checkbox')).toHaveCount(0);
});

test('Link to… keeps the item in the Inbox with its chip; Undo removes the link', async ({
  page,
}) => {
  const garden = e2eProject(1, 'Garden');
  await mockApi(page, { projects: [garden] });
  const api = await mockStorage(page, {
    titles: { [garden.id]: 'Garden' },
    items: [storageTask(1, 'Buy seeds')],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  const list = page.getByRole('region', { name: 'Inbox items' });
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Select', exact: true })).toBeVisible();
  await page.keyboard.press('j');
  await expect(list.getByRole('link', { name: 'Buy seeds' })).toBeFocused();
  await page.keyboard.press('l');
  await page
    .getByRole('dialog', { name: 'Link “Buy seeds” to…' })
    .getByRole('button', { name: 'Garden' })
    .click();
  await expect(page.getByText('Linked “Buy seeds” to Garden')).toBeVisible();
  await expect(list.getByRole('link', { name: 'Buy seeds' })).toBeVisible();
  await expect(list.getByRole('list', { name: 'Links of Buy seeds' })).toHaveText('Garden');
  expect(api.items[0]).toMatchObject({ home: 'inbox' });
  await page
    .locator('[data-tone="info"]')
    .filter({ hasText: 'Linked “Buy seeds” to Garden' })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(list.getByRole('list', { name: 'Links of Buy seeds' })).toHaveCount(0);
  await expect(list.getByRole('link', { name: 'Buy seeds' })).toBeVisible();
  expect(api.links).toHaveLength(0);
});

test('Link & file sends a task to Tasks; one Undo unlinks it and brings it back', async ({
  page,
}) => {
  const garden = e2eProject(1, 'Garden');
  await mockApi(page, { projects: [garden] });
  const api = await mockStorage(page, {
    titles: { [garden.id]: 'Garden' },
    items: [storageTask(1, 'Buy seeds')],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  const list = page.getByRole('region', { name: 'Inbox items' });
  await list.getByRole('button', { name: 'Actions for Buy seeds' }).click({ force: true });
  await page.getByRole('menuitem', { name: 'Link & file' }).click();
  await page
    .getByRole('dialog', { name: 'Link & file “Buy seeds”' })
    .getByRole('button', { name: 'Garden' })
    .click();
  // the row leaves at once (optimistic); the toast shows only after the move and the link succeeded
  await expect(page.getByText('Inbox is empty — nice')).toBeVisible();
  await expect(page.getByText('Linked and filed “Buy seeds” (Garden)')).toBeVisible();
  expect(api.items[0]).toMatchObject({ home: 'tasks', folderId: null });
  expect(api.links).toHaveLength(1);
  await page
    .locator('[data-tone="info"]')
    .filter({ hasText: 'Linked and filed' })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect(list.getByRole('link', { name: 'Buy seeds' })).toBeVisible();
  await expect.poll(() => api.links.length).toBe(0);
  expect(api.items[0]).toMatchObject({ home: 'inbox' });
});

test('move a document between folders', async ({ page }) => {
  await mockApi(page);
  const travel = storageFolder(1, 'Travel');
  const home = storageFolder(2, 'Home');
  const api = await mockStorage(page, {
    items: [storageDoc(1, 'Packing list', travel.id)],
    folders: [travel, home],
  });
  await page.goto(`/s/${FAMILY}/resources`);
  await page.getByRole('link', { name: 'Travel' }).click();
  const contents = page.getByRole('region', { name: 'Folder contents' });
  await expect(contents.getByRole('link', { name: 'Packing list' })).toBeVisible();
  await contents.getByRole('button', { name: 'Actions for Packing list' }).click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  await page
    .getByRole('dialog', { name: 'Move “Packing list” to…' })
    .getByRole('button', { name: 'Home' })
    .click();
  await expect(page.getByText('Moved “Packing list” to Home')).toBeVisible();
  await expect(page.getByText('This folder is empty.')).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Breadcrumb' })
    .getByRole('link', { name: 'Resources' })
    .click();
  await page.getByRole('link', { name: 'Home' }).click();
  await expect(contents.getByRole('link', { name: 'Packing list' })).toBeVisible();
  expect(api.items[0]).toMatchObject({ home: 'resources', folderId: home.id });
});

test('delete a folder and restore it from the Trash', async ({ page }) => {
  await mockApi(page);
  const api = await mockStorage(page, { folders: [storageFolder(1, 'Drafts')] });
  await page.goto(`/s/${FAMILY}/resources`);
  const contents = page.getByRole('region', { name: 'Folder contents' });
  await contents.getByRole('button', { name: 'Actions for Drafts' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByText('Moved “Drafts” to Trash')).toBeVisible();
  await expect(page.getByText('No resources yet.')).toBeVisible();

  await page.goto(`/s/${FAMILY}/trash`);
  const trash = page.getByRole('region', { name: 'Trash entries' });
  await expect(trash.getByText('Drafts')).toBeVisible();
  await expect(trash.getByText(/deleted by you/)).toBeVisible();
  await expect(trash.getByText('30 days left')).toBeVisible();
  await trash.getByRole('button', { name: 'Restore Drafts' }).click();
  await expect(page.getByText('“Drafts” restored')).toBeVisible();
  await expect(page.getByText('Trash is empty.')).toBeVisible();
  expect(api.folders[0]!.deletedAt).toBeNull();
});

test('delete a document from the Resources list and restore it from the Trash (PA-19)', async ({
  page,
}) => {
  await mockApi(page);
  const doc = { ...storageDoc(1, 'Packing list'), home: 'resources' as const };
  const api = await mockStorage(page, { items: [doc] });
  await page.goto(`/s/${FAMILY}/resources`);
  const contents = page.getByRole('region', { name: 'Folder contents' });
  await contents.getByRole('button', { name: 'Actions for Packing list' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(page.getByText('Moved “Packing list” to Trash')).toBeVisible();
  await expect(page.getByText('No resources yet.')).toBeVisible();

  await page.goto(`/s/${FAMILY}/trash`);
  const trash = page.getByRole('region', { name: 'Trash entries' });
  await trash.getByRole('button', { name: 'Restore Packing list' }).click();
  await expect(page.getByText('“Packing list” restored')).toBeVisible();
  await expect(page.getByText('Trash is empty.')).toBeVisible();
  expect(api.items[0]!.deletedAt).toBeNull();
  await page.goto(`/s/${FAMILY}/resources`);
  await expect(contents.getByRole('link', { name: 'Packing list' })).toBeVisible();
});

test('delete an entry from the Archive; restored from the Trash it is back in the Archive (PA-20)', async ({
  page,
}) => {
  await mockApi(page);
  const doc = {
    ...storageDoc(1, 'Old plan'),
    home: 'resources' as const,
    archivedAt: '2026-12-20T10:00:00.000Z',
  };
  const api = await mockStorage(page, { items: [doc] });
  await page.goto(`/s/${FAMILY}/archive`);
  await page.getByRole('button', { name: 'Delete Old plan' }).click();
  await expect(page.getByText('Moved “Old plan” to Trash')).toBeVisible();
  await expect(page.getByText('Nothing archived.')).toBeVisible();

  await page.goto(`/s/${FAMILY}/trash`);
  const trash = page.getByRole('region', { name: 'Trash entries' });
  await trash.getByRole('button', { name: 'Restore Old plan' }).click();
  await expect(page.getByText('“Old plan” restored')).toBeVisible();
  expect(api.items[0]).toMatchObject({ deletedAt: null, archivedAt: '2026-12-20T10:00:00.000Z' });
  await page.goto(`/s/${FAMILY}/archive`);
  await expect(page.getByRole('button', { name: 'Unarchive Old plan' })).toBeVisible();
});
