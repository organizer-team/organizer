import { expect, test } from '@playwright/test';
import { e2eProject, e2eTask, FAMILY, mockApi, mockOidc, pushStream, signedIn } from './mock.ts';

// The task card (plan section 5, step 4) against the mocked API (state kept across reloads) and a
// mocked live stream.
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const panel = (page: import('@playwright/test').Page) =>
  page.getByRole('dialog', { name: 'Task details' });

test('open a task from Tasks, edit title and description, reload: persisted', async ({ page }) => {
  const api = await mockApi(page, { tasks: [e2eTask(1, 'Water the plants')] });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByRole('link', { name: 'Water the plants' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks/${String(api.tasks[0]!.id)}$`));
  const title = panel(page).getByRole('textbox', { name: 'Title' });
  await title.fill('Water the garden');
  await title.press('Enter');
  const description = panel(page).getByLabel('Description');
  await description.fill('Every pot.\nSee https://example.com/plants');
  await expect(panel(page).getByText('Saved')).toBeVisible();
  await page.reload();
  await expect(panel(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Water the garden');
  await expect(panel(page).getByRole('link', { name: 'https://example.com/plants' })).toBeVisible();
});

test('a monthly "third Friday" repeat shows its preview', async ({ page }) => {
  const api = await mockApi(page, {
    tasks: [{ ...e2eTask(1, 'Pay rent'), dueDate: '2030-01-18' }],
  });
  await page.goto(`/s/${FAMILY}/tasks/${String(api.tasks[0]!.id)}`);
  await panel(page).getByRole('button', { name: 'Repeat: Does not repeat' }).click();
  await page.getByRole('radio', { name: 'Monthly' }).check();
  await page.getByRole('radio', { name: 'On the third Friday' }).check();
  await expect(
    page.getByRole('region', { name: 'Next due dates' }).getByRole('listitem'),
  ).toHaveText(['18 Jan 2030', '15 Feb 2030', '15 Mar 2030']);
  await panel(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(
    panel(page).getByRole('button', { name: 'Repeat: Monthly on the third Fri' }),
  ).toBeVisible();
  expect(api.writes.at(-1)?.body).toMatchObject({ repeatRule: 'FREQ=MONTHLY;BYDAY=3FR' });
});

test('link a task to a project and see it on the project page', async ({ page }) => {
  const api = await mockApi(page, {
    projects: [e2eProject(1, 'Garden')],
    tasks: [e2eTask(1, 'Buy seeds')],
  });
  await page.goto(`/s/${FAMILY}/tasks/${String(api.tasks[0]!.id)}`);
  await panel(page).getByRole('button', { name: 'Add link' }).click();
  await page.getByRole('checkbox', { name: /Garden/ }).check();
  // the picked project shows as a chip with ✕ (the shared multi-select picker, P13EscalateOverflow)
  await expect(page.getByRole('button', { name: 'Remove Garden' })).toBeVisible();
  // the link is applied at once on screen; wait until the server has it before leaving
  await expect.poll(() => api.links.length).toBe(1);
  await page.goto(`/s/${FAMILY}/projects/${String(api.projects[0]!.id)}`);
  await expect(page.getByRole('region', { name: 'Tasks' }).getByText('Buy seeds')).toBeVisible();
});

test('quick add with Shift+Enter opens the panel; Back closes it', async ({ page }) => {
  await mockApi(page, { tasks: [e2eTask(1, 'Existing')] });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByLabel('Add task').fill('Call the plumber');
  await page.getByLabel('Add task').press('Shift+Enter');
  await expect(panel(page).getByRole('textbox', { name: 'Title' })).toHaveValue('Call the plumber');
  await page.goBack();
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks$`));
});

test('the task sheet: opens over the list, edits, Esc closes, Back closes', async ({ page }) => {
  const api = await mockApi(page, { tasks: [e2eTask(1, 'Water the plants')] });
  const id = String(api.tasks[0]!.id);
  await page.goto(`/s/${FAMILY}/tasks`);
  const row = page.getByRole('link', { name: 'Water the plants' });
  await row.click();
  await expect(panel(page)).toBeVisible();
  // the list stays underneath the sheet (inert while the modal sheet is open)
  await expect(page.getByRole('region', { name: 'Tasks', includeHidden: true })).toBeAttached();
  const title = panel(page).getByRole('textbox', { name: 'Title' });
  await title.fill('Water the garden');
  await title.press('Enter');
  await expect.poll(() => api.writes.length).toBeGreaterThan(0);
  expect(api.writes.at(-1)?.body).toMatchObject({ title: 'Water the garden' });
  // Esc closes; focus returns to the row
  await panel(page).getByRole('button', { name: 'Close task' }).focus();
  await page.keyboard.press('Escape');
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks$`));
  await expect(page.getByRole('link', { name: 'Water the garden' })).toBeFocused();
  // browser Back closes it too
  await page.getByRole('link', { name: 'Water the garden' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks/${id}$`));
  await expect(panel(page)).toBeVisible();
  await page.goBack();
  await expect(panel(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks$`));
});

test('the repeat popover opens by its field; Esc closes only the popover', async ({ page }) => {
  const api = await mockApi(page, {
    tasks: [{ ...e2eTask(1, 'Pay rent'), dueDate: '2030-01-18' }],
  });
  await page.goto(`/s/${FAMILY}/tasks/${String(api.tasks[0]!.id)}`);
  const button = panel(page).getByRole('button', { name: 'Repeat: Does not repeat' });
  await button.click();
  const popover = panel(page).getByRole('dialog', { name: 'Repeat' });
  await expect(popover).toBeVisible();
  await expect(panel(page).getByRole('textbox', { name: 'Title' })).toBeVisible();
  await popover.getByRole('radio', { name: 'Daily' }).check();
  await page.keyboard.press('Escape');
  await expect(popover).toBeHidden();
  await expect(panel(page)).toBeVisible();
  await expect(button).toBeFocused();
  expect(api.writes).toHaveLength(0);
  await button.click();
  await popover.getByRole('radio', { name: 'Weekly' }).check();
  await popover.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(popover).toBeHidden();
  await expect(panel(page).getByRole('button', { name: /^Repeat: Weekly/ })).toBeVisible();
  expect(api.writes.at(-1)?.body).toMatchObject({ repeatRule: expect.stringContaining('WEEKLY') });
});

test('a live change shows in the open panel without overwriting a focused field', async ({
  page,
}) => {
  const api = await mockApi(page, { tasks: [e2eTask(1, 'Water the plants')] });
  const id = String(api.tasks[0]!.id);
  await page.goto(`/s/${FAMILY}/tasks/${id}`);
  // under the modal sheet (aria-hidden while it is open)
  await expect(
    page.getByRole('status', { name: 'Live updates: connected', includeHidden: true }),
  ).toBeVisible();
  const title = panel(page).getByRole('textbox', { name: 'Title' });
  await title.click();
  // the 24 px title reaches past the box centre, where the click lands: type at the end
  await title.press('End');
  await title.pressSequentially(' now');
  // someone else changes the title and the description
  Object.assign(api.tasks[0]!, { title: 'Remote title', description: 'Remote text', version: 2 });
  await pushStream(page, { type: 'task.updated', id, spaceId: FAMILY, version: 2 });
  await expect(panel(page).getByText('Remote text')).toBeVisible();
  await expect(title).toHaveValue('Water the plants now');
});
