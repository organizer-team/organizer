import { expect, test } from '@playwright/test';
import { e2eInbox, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const NOW = '2026-12-22T15:30:00.000Z';
const ME = '00000000-0000-4000-8000-0000000000aa';

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.clock.setFixedTime(new Date(NOW));
});

async function openInbox(page: import('@playwright/test').Page) {
  const [task, doc] = e2eInbox();
  await mockApi(page, {
    now: NOW,
    inbox: [
      { ...task, createdAt: NOW, createdBy: ME },
      { ...doc, createdAt: NOW, createdBy: ME },
    ],
    members: [
      { userId: ME, name: 'Alex Morgan', email: 'a@x.test', avatarUrl: null, role: 'owner' },
    ],
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeVisible();
}

test('drag an Inbox row onto Tasks in the sidebar and Undo', async ({ page }) => {
  await openInbox(page);

  const row = page.locator('li[data-row]').filter({ hasText: 'Renew bike insurance' });
  const tasksTarget = page.locator('nav[aria-label="Sidebar"] li[data-drop-target="tasks"]');

  await row.dragTo(tasksTarget);

  await expect(page.getByText(/Moved “Renew bike insurance” to Tasks/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open' })).toBeVisible();

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('link', { name: 'Renew bike insurance' })).toBeVisible();
});

test('press S on a focused Inbox row to open Send to… and move to Resources', async ({ page }) => {
  await openInbox(page);

  const rowLink = page.getByRole('link', { name: 'Renew bike insurance' });
  await rowLink.focus();
  await page.keyboard.press('s');

  const menu = page.getByRole('menu', { name: 'Send to' });
  await expect(menu).toBeVisible();

  await menu.getByRole('menuitem', { name: /Resources/ }).click();
  await expect(
    page.getByText(/“Renew bike insurance” is a document now and moved to Resources/),
  ).toBeVisible();
});
