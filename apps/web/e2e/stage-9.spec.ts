import { expect, test } from '@playwright/test';
import { e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

test('Stage 9: interactive Group panel, multi-project items, and no Assigned to me quick filter', async ({
  page,
}) => {
  await mockApi(page, {
    tasks: [
      {
        ...e2eTask(1, 'Multi-project task'),
        links: [
          { id: '00000000-0000-4000-8000-000000000901', title: 'Alpha', kind: 'project' },
          { id: '00000000-0000-4000-8000-000000000902', title: 'Beta', kind: 'project' },
        ],
      },
    ],
  });

  await page.goto(`/s/${FAMILY}/tasks`);
  await expect(page.getByText('Multi-project task')).toBeVisible();
  // #55: Assigned to me is removed from Quick filters
  await expect(page.getByRole('button', { name: 'Assigned to me' })).toHaveCount(0);

  // #53 & #54: open Group panel, deactivate Status -> flat list, then activate Project -> task appears in both groups
  await page.getByRole('button', { name: /Group: Status/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Group by' });
  await expect(dialog).toBeVisible();
  const tasksRegion = page.getByRole('region', { name: 'Tasks' });
  await dialog.getByRole('button', { name: 'Status', exact: true }).click();
  await expect(tasksRegion.getByRole('heading', { level: 2 })).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Project', exact: true }).click();
  await expect(tasksRegion.getByRole('heading', { level: 2 })).toHaveText(['Alpha 1', 'Beta 1']);
  await expect(page.getByText('Multi-project task')).toHaveCount(2);
});

test('Stage 9: date and time format settings in Calendar settings', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto('/settings/calendar');
  await expect(page.getByRole('group', { name: 'Date format' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Time format' })).toBeVisible();

  await page.getByRole('radio', { name: 'ISO (2026-12-18)' }).click();
  await page.getByRole('radio', { name: '12-hour (2:05 PM)' }).click();

  await expect
    .poll(() =>
      api.patches.some(
        (p) => (p as { preferences?: { dateFormat?: string } })?.preferences?.dateFormat === 'iso',
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      api.patches.some(
        (p) => (p as { preferences?: { timeFormat?: string } })?.preferences?.timeFormat === '12h',
      ),
    )
    .toBe(true);
});
