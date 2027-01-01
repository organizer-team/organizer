import { expect, test } from '@playwright/test';
import { e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

test('Stage 10 (#57, #59, #60): Tasks defaults, favicon, and dynamic document.title', async ({
  page,
}) => {
  const task = e2eTask(1, 'Plan weekend trip');
  await mockApi(page, { tasks: [task] });

  await page.goto(`/s/${FAMILY}/tasks`);
  await expect(page.getByText('Plan weekend trip')).toBeVisible();

  // #57: default Sort: Manual and Group: None
  await expect(page.getByRole('button', { name: 'Sort: Manual' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Group: None' })).toBeVisible();

  // #59: favicon link in head and /favicon.svg loads with 200
  const iconHref = await page.locator('link[rel="icon"]').getAttribute('href');
  expect(iconHref).toBe('/favicon.svg');
  const iconRes = await page.request.get('/favicon.svg');
  expect(iconRes.status()).toBe(200);

  // #60: dynamic document.title on Tasks, TaskPanel open/close, and Calendar
  await expect(page).toHaveTitle('Tasks — Organizer');
  await page.getByRole('link', { name: 'Plan weekend trip' }).click();
  await expect(page.getByRole('dialog', { name: 'Task details' })).toBeVisible();
  await expect(page).toHaveTitle('Plan weekend trip — Organizer');

  await page.getByRole('button', { name: 'Close task' }).click();
  await expect(page.getByRole('dialog', { name: 'Task details' })).toHaveCount(0);
  await expect(page).toHaveTitle('Tasks — Organizer');

  await page.goto(`/s/${FAMILY}/calendar`);
  await expect(page).toHaveTitle('Calendar — Organizer');
});

test('Stage 10 (#58): Send to Resources works from an opened task document', async ({ page }) => {
  const task = e2eTask(1, 'Spec document task');
  await mockApi(page, { tasks: [task] });

  const kindBodies: unknown[] = [];
  const sendBodies: unknown[] = [];
  const baseDoc = {
    id: task.id,
    spaceId: FAMILY,
    title: task.title,
    description: '',
    position: 'a0',
    home: 'tasks',
    folderId: null,
    entityKind: 'task',
    version: 3,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    createdBy: '00000000-0000-4000-8000-000000000101',
    updatedBy: '00000000-0000-4000-8000-000000000101',
    archivedAt: null,
    archivedBy: null,
  };
  await page.route('**/api/documents/*', async (route) => {
    const url = route.request().url();
    if (url.endsWith(`/api/documents/${task.id}`) && route.request().method() === 'GET') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(baseDoc),
      });
      return;
    }
    await route.fallback();
  });
  await page.route('**/api/items/kind-batch', async (route) => {
    kindBodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        results: [
          {
            ok: true,
            previousKind: 'task',
            carried: [],
            warnings: [],
            item: {
              ...baseDoc,
              type: 'document',
              entityKind: 'document',
              home: 'inbox',
              version: 4,
            },
          },
        ],
      }),
    });
  });
  await page.route('**/api/items/send-batch', async (route) => {
    sendBodies.push(route.request().postDataJSON());
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        results: [
          {
            ok: true,
            item: {
              ...baseDoc,
              type: 'document',
              entityKind: 'document',
              home: 'resources',
              version: 5,
            },
          },
        ],
      }),
    });
  });

  await page.goto(`/s/${FAMILY}/documents/${task.id}`);
  await expect(page).toHaveTitle('Spec document task — Organizer');

  await page.getByRole('button', { name: 'Actions for Spec document task' }).click();
  await page.getByRole('menuitem', { name: 'Send to…' }).click();
  const dialog = page.getByRole('dialog', { name: /Send to/i });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('menuitem', { name: /Resources/i }).click();

  await expect.poll(() => kindBodies.length).toBe(1);
  await expect.poll(() => sendBodies.length).toBe(1);
  expect(kindBodies[0]).toMatchObject({
    items: [{ id: task.id, kind: 'document', baseVersion: 3 }],
  });
  expect(sendBodies[0]).toMatchObject({
    items: [{ id: task.id, baseVersion: 4 }],
  });
});
