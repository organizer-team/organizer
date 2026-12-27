import { expect, test } from '@playwright/test';
import { e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// Undo of a routine completion from the Agenda completion row and from the task panel, against the
// mocked API (a daily routine: complete moves the due date one day, undo moves it back). The browser
// runs in UTC, like the mock's dates.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const today = () => new Date().toISOString().slice(0, 10);

test('a daily routine: undo from the Agenda row, then from the task panel', async ({ page }) => {
  const api = await mockApi(page, {
    tasks: [
      {
        ...e2eTask(1, 'Water the plants'),
        dueDate: today(),
        repeatRule: 'FREQ=DAILY',
        repeatStart: today(),
      },
    ],
  });
  const task = api.tasks[0]!;
  await page.goto(`/s/${FAMILY}/agenda`);
  const todayRegion = page.getByRole('region', { name: 'Today' });

  // complete in Agenda: the completion row replaces the task, which moves to tomorrow
  await todayRegion.getByRole('checkbox', { name: 'Done: Water the plants' }).check();
  const mark = todayRegion.getByRole('button', { name: 'Undo completion of Water the plants' });
  await expect(mark).toBeVisible();
  await expect.poll(() => task.dueDate).not.toBe(today());

  // undo via the row: back to today's due date and To do
  await mark.click();
  await expect(page.getByText('Completion undone')).toBeVisible();
  await expect.poll(() => task.dueDate).toBe(today());
  expect(task.status).toBe('todo');
  await expect(
    todayRegion.getByRole('checkbox', { name: 'Done: Water the plants' }),
  ).not.toBeChecked();
  await expect(mark).toBeHidden();

  // complete again, open the panel, undo there
  await todayRegion.getByRole('checkbox', { name: 'Done: Water the plants' }).check();
  await expect(mark).toBeVisible();
  await todayRegion.getByRole('link', { name: 'Water the plants' }).click();
  const panel = page.getByRole('dialog', { name: 'Task details' });
  const line = panel.getByTestId('last-done');
  await expect(line).toContainText('Last done today');
  await expect(line).toContainText('by you');
  await line.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => task.dueDate).toBe(today());
  await expect(panel.getByLabel('Status')).toContainText('To do');
  await expect(panel.getByTestId('due-text')).toBeVisible();
  // that completion is gone; the panel shows no line any more
  await expect(line).toBeHidden();
});
