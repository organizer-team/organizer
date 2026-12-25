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

test('triage three Inbox items with the keyboard (link, move, archive) and Undo', async ({
  page,
}) => {
  await mockApi(page, { projects: [e2eProject(1, 'Garden')] });
  const travel = storageFolder(1, 'Travel');
  const api = await mockStorage(page, {
    items: [
      storageTask(1, 'Buy seeds'),
      storageTask(2, 'Book hotel'),
      storageTask(3, 'Old receipt'),
    ],
    folders: [travel],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  const list = page.getByRole('region', { name: 'Inbox items' });
  await expect(list.getByRole('listitem')).toHaveCount(3);

  // 1. Link "Buy seeds" to the Garden project
  await page.keyboard.press('j');
  await expect(list.getByRole('link', { name: 'Buy seeds' })).toBeFocused();
  await page.keyboard.press('l');
  await page
    .getByRole('dialog', { name: 'Link “Buy seeds” to…' })
    .getByRole('button', { name: 'Garden' })
    .click();
  await expect(page.getByText('Linked “Buy seeds” to Garden')).toBeVisible();
  await expect(list.getByRole('listitem')).toHaveCount(2);

  // 2. Move "Book hotel" to the Travel folder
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

  expect(api.items.find((i) => i.title === 'Buy seeds')).toMatchObject({ home: 'resources' });
  expect(api.links).toHaveLength(1);
  expect(api.items.find((i) => i.title === 'Book hotel')).toMatchObject({ folderId: travel.id });
  expect(api.items.find((i) => i.title === 'Old receipt')).toMatchObject({ archivedAt: null });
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
  await expect(page.getByText('Folder “Drafts” moved to Trash')).toBeVisible();
  await expect(page.getByText('No resources yet.')).toBeVisible();

  await page.goto(`/s/${FAMILY}/trash`);
  const trash = page.getByRole('region', { name: 'Trash entries' });
  await expect(trash.getByText('Drafts')).toBeVisible();
  await expect(trash.getByText(/Deleted by you · .+ · 30 days left/)).toBeVisible();
  await trash.getByRole('button', { name: 'Restore Drafts' }).click();
  await expect(page.getByText('“Drafts” restored')).toBeVisible();
  await expect(page.getByText('Trash is empty.')).toBeVisible();
  expect(api.folders[0]!.deletedAt).toBeNull();
});
