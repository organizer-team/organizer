import { expect, test } from '@playwright/test';
import {
  e2eProject,
  e2eTask,
  FAMILY,
  mockApi,
  mockOidc,
  pushStream,
  signedIn,
  streamConnects,
} from './mock.ts';

// The lists step (Projects, Tasks, live updates) against the mocked API and a mocked stream.
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const heads = (page: import('@playwright/test').Page) =>
  page.getByRole('list', { name: 'Active projects' }).getByRole('heading', { level: 2 });

test('create a project', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto(`/s/${FAMILY}/projects`);
  await expect(page.getByText('No active projects.')).toBeVisible();
  await page.getByRole('button', { name: 'New project' }).click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByLabel('Title').fill('Garden shed');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(dialog).toBeHidden();
  await expect(heads(page)).toHaveText(['Garden shed']);
  expect(api.writes[0]).toMatchObject({ path: '/api/projects', body: { title: 'Garden shed' } });
});

test('reorder by drag', async ({ page }) => {
  const api = await mockApi(page, {
    projects: [e2eProject(1, 'First'), e2eProject(2, 'Second'), e2eProject(3, 'Third')],
  });
  await page.goto(`/s/${FAMILY}/projects`);
  await expect(heads(page)).toHaveText(['First', 'Second', 'Third']);
  // by the six-dot handle (pointer drag with a live placeholder, 2026-12-29)
  const from = await page.getByRole('button', { name: 'Reorder Third' }).boundingBox();
  const to = await page.getByRole('heading', { name: 'First' }).boundingBox();
  if (!from || !to) throw new Error('no layout');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y - 10, { steps: 4 });
  await page.mouse.move(to.x + 20, to.y - 4, { steps: 10 });
  await page.mouse.up();
  await expect(heads(page)).toHaveText(['Third', 'First', 'Second']);
  expect(api.writes.some((w) => w.path.endsWith('/move'))).toBe(true);
});

test('complete a task with Undo', async ({ page }) => {
  const api = await mockApi(page, { tasks: [e2eTask(1, 'Water the plants')] });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByRole('checkbox', { name: 'Done: Water the plants' }).check();
  await expect(page.getByText('Task completed')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('checkbox', { name: 'Done: Water the plants' })).not.toBeChecked();
  expect(api.writes.map((w) => (w.body as { status: string }).status)).toEqual(['done', 'todo']);
});

test('change sort and reload: persisted', async ({ page }) => {
  await mockApi(page, { projects: [e2eProject(1, 'Bravo'), e2eProject(2, 'Alpha')] });
  await page.goto(`/s/${FAMILY}/projects`);
  await expect(heads(page)).toHaveText(['Bravo', 'Alpha']);
  await page.getByRole('button', { name: 'Sort: Manual' }).click();
  await page.getByRole('menuitemradio', { name: 'Title' }).click();
  await expect(heads(page)).toHaveText(['Alpha', 'Bravo']);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sort: Title' })).toBeVisible();
  await expect(heads(page)).toHaveText(['Alpha', 'Bravo']);
});

test('Tasks: the Status filter hides done tasks and is kept after a reload', async ({ page }) => {
  await mockApi(page, {
    tasks: [e2eTask(1, 'Open one'), { ...e2eTask(2, 'Finished one'), status: 'done', done: true }],
  });
  await page.goto(`/s/${FAMILY}/tasks`);
  await expect(page.getByRole('link', { name: 'Finished one' })).toBeVisible();
  await page.getByRole('button', { name: 'Status', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'To do' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'In progress' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Status: To do, In progress' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Finished one' })).toBeHidden();
  await expect(page.getByRole('link', { name: 'Open one' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Status: To do, In progress' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Finished one' })).toBeHidden();
});

test('Tasks: the Project filter shows the linked tasks; Clear shows all again', async ({
  page,
}) => {
  const api = await mockApi(page, {
    projects: [e2eProject(1, 'Garden')],
    tasks: [e2eTask(1, 'Buy seeds'), e2eTask(2, 'Call the bank')],
  });
  api.links.push({
    id: '00000000-0000-4000-8000-000000009001',
    projectId: String(api.projects[0]!.id),
    taskId: String(api.tasks[0]!.id),
  });
  await page.goto(`/s/${FAMILY}/tasks`);
  await expect(page.getByRole('link', { name: 'Call the bank' })).toBeVisible();
  await page.getByRole('button', { name: 'Project', exact: true }).click();
  await page.getByRole('menuitemradio', { name: 'Garden' }).click();
  await expect(page.getByRole('button', { name: 'Project: Garden' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Call the bank' })).toBeHidden();
  await expect(page.getByRole('link', { name: 'Buy seeds' })).toBeVisible();
  await page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Clear' }).click();
  await expect(page.getByRole('link', { name: 'Call the bank' })).toBeVisible();
});

test('a live update appears without a reload', async ({ page }) => {
  const api = await mockApi(page, { projects: [e2eProject(1, 'First')] });
  await page.goto(`/s/${FAMILY}/projects`);
  await expect(heads(page)).toHaveText(['First']);
  await expect(page.getByRole('status', { name: 'Live updates: connected' })).toBeVisible();
  const added = e2eProject(2, 'Added elsewhere');
  api.projects.push(added);
  await pushStream(page, { type: 'project.created', id: added.id, spaceId: FAMILY, version: 1 });
  await expect(heads(page)).toHaveText(['First', 'Added elsewhere']);
  // the event path, not a reconnect refetch: the stream was opened once
  expect(await streamConnects(page)).toBe(1);
});

test('a viewer sees no edit controls', async ({ page }) => {
  await mockApi(page, {
    familyRole: 'viewer',
    projects: [e2eProject(1, 'First')],
    tasks: [e2eTask(1, 'Water the plants')],
  });
  await page.goto(`/s/${FAMILY}/projects`);
  await expect(heads(page)).toHaveText(['First']);
  await expect(page.getByRole('button', { name: /Reorder/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Actions for/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'New project' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.goto(`/s/${FAMILY}/tasks`);
  await expect(page.getByText('Water the plants')).toBeVisible();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
});
