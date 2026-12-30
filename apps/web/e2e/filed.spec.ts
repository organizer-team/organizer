import { expect, test, type Page, type Route } from '@playwright/test';
import { API, e2eInbox, e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// Outside the Inbox (capture-classify PR 13, docs/mockups/outside-inbox): the "In Inbox" marker,
// Change type of a filed task and its Undo, Create project from this…, and restoring a version of
// another kind. The routes PR 13 adds are answered here on top of the shared mock.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const NOW = '2026-12-22T15:30:00.000Z';
const cors = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' };
const reply = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, headers: cors, body: JSON.stringify(body) });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.clock.setFixedTime(new Date(NOW));
});

const [inboxTask, inboxDoc, inboxEvent] = e2eInbox();
const filed = {
  ...e2eTask(1, 'Dentist with Maya'),
  home: 'tasks',
  dueDate: '2026-12-23',
  version: 1,
};
/** The Inbox row of the filed task once its type changed (an event). */
const asEvent = (version: number) => ({
  ...inboxEvent,
  id: filed.id,
  title: filed.title,
  version,
});

async function overlay(page: Page, handle: (route: Route, path: string, body: unknown) => unknown) {
  await page.route(`${API}/api/**`, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fallback();
    const path = new URL(req.url()).pathname;
    const done = handle(route, path, req.postDataJSON());
    if (done === undefined) return route.fallback();
    await done;
  });
}

test('the In Inbox marker opens the item in the Inbox panel', async ({ page }) => {
  const unsent = {
    ...e2eTask(2, 'Renew bike insurance'),
    id: inboxTask!.id,
    home: 'inbox',
    dueDate: '2026-12-23',
  };
  await mockApi(page, {
    now: NOW,
    tasks: [unsent],
    inbox: [{ ...inboxTask, dueDate: '2026-12-23' }],
  });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page
    .getByRole('link', { name: 'In Inbox: open Renew bike insurance in the Inbox' })
    .click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/inbox/items/${inboxTask!.id}$`));
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('change a filed task to an event and back with Undo (it stays in the Inbox)', async ({
  page,
}) => {
  const api = await mockApi(page, { now: NOW, tasks: [{ ...filed }] });
  const writes: { path: string; body: unknown }[] = [];
  await overlay(page, (route, path, body) => {
    if (path === `/api/items/${filed.id}/kind`) {
      writes.push({ path, body });
      const kind = (body as { kind: string }).kind;
      if (kind === 'event') {
        api.tasks = api.tasks.filter((t) => t.id !== filed.id);
        api.inbox = [asEvent(2)];
        const item = { ...asEvent(2) } as Record<string, unknown>;
        delete item.type;
        delete item.links;
        return reply(route, 200, { item, previousKind: 'task', carried: [], warnings: [] });
      }
      api.inbox = [{ ...inboxTask, id: filed.id, title: filed.title, version: 3 }];
      api.tasks = [{ ...filed, home: 'inbox', version: 3 }];
      const item = {
        ...(inboxTask as object),
        id: filed.id,
        title: filed.title,
        version: 3,
      } as Record<string, unknown>;
      delete item.type;
      delete item.links;
      return reply(route, 200, { item, previousKind: 'event', carried: [], warnings: [] });
    }
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/tasks/${filed.id}`);
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  await sheet.getByRole('button', { name: 'Actions for Dentist with Maya' }).click();
  await page.getByRole('menuitem', { name: /Change type/ }).click();
  const sub = page.getByRole('menu', { name: 'Change type' });
  await expect(sub.getByText('It will move back to the Inbox')).toBeVisible();
  await sub.getByRole('menuitem', { name: /^Event/ }).click();
  const toast = page.getByRole('status').filter({ hasText: 'is an event now' });
  await expect(toast).toBeVisible();
  await expect(toast.getByRole('button', { name: 'Open' })).toBeVisible();
  expect(writes[0]).toMatchObject({ body: { kind: 'event', baseVersion: 1, today: '2026-12-22' } });
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1]).toMatchObject({ body: { kind: 'task', baseVersion: 2 } });
  // CC-05 c2: Undo only changes the kind back; the task stays in the Inbox until it is sent
  await page.waitForTimeout(300);
  expect(writes).toHaveLength(2);
});

test('Create project from a document in the Inbox opens the new project', async ({ page }) => {
  const api = await mockApi(page, { now: NOW, inbox: [inboxDoc!] });
  let sent: unknown;
  const projectId = '00000000-0000-4000-8000-00000000e001';
  await overlay(page, (route, path, body) => {
    if (path !== `/api/items/${inboxDoc!.id}/escalate`) return undefined;
    sent = body;
    const project = {
      ...(api.projects[0] ?? {}),
      id: projectId,
      spaceId: FAMILY,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      createdBy: null,
      updatedBy: null,
      archivedAt: null,
      archivedBy: null,
      title: 'Kitchen shelves',
      description: '',
      deadline: null,
      status: 'active',
      completedAt: null,
      position: 'a0',
      column: 0,
      activityAt: NOW,
    };
    api.projects.push(project);
    const item = { ...(inboxDoc as object) } as Record<string, unknown>;
    delete item.type;
    delete item.links;
    return reply(route, 201, {
      project,
      link: {
        id: '00000000-0000-4000-8000-00000000e101',
        spaceId: FAMILY,
        from: { type: 'project', id: projectId },
        to: { type: 'document', id: inboxDoc!.id },
        position: 'a0',
      },
      item,
    });
  });
  await page.goto(`/s/${FAMILY}/inbox`);
  const row = page
    .getByRole('region', { name: 'Inbox items' })
    .getByRole('listitem')
    .filter({ hasText: 'Ideas for the kitchen shelves' });
  await row.getByRole('button', { name: /^Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Create project from this…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Create project from this' });
  await dialog.getByLabel('Title').fill('Kitchen shelves');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/projects/${projectId}$`));
  await expect(page.getByText('Created project “Kitchen shelves”')).toBeVisible();
  expect(sent).toMatchObject({ to: 'project', title: 'Kitchen shelves' });
});

test('restore a version of another kind: it becomes an event in the Inbox', async ({ page }) => {
  const api = await mockApi(page, { now: NOW, tasks: [{ ...filed, version: 2 }] });
  let restored = '';
  const rev = (version: number, entityKind: string, changedFields: string[]) => ({
    version,
    authorIds: [],
    changedFields,
    createdAt: `2026-12-2${version}T10:00:00.000Z`,
    kind: 'edit',
    entityKind,
  });
  await overlay(page, (route, path, body) => {
    if (path === `/api/items/${filed.id}/revisions`)
      return reply(route, 200, {
        items: [rev(2, 'task', ['kind']), rev(1, 'event', [])],
        nextCursor: null,
      });
    if (path === `/api/tasks/${filed.id}/revisions/1/restore`) {
      restored = JSON.stringify(body);
      api.tasks = [];
      api.inbox = [asEvent(3)];
      const item = { ...asEvent(3) } as Record<string, unknown>;
      delete item.type;
      delete item.links;
      return reply(route, 200, { ...item, movedToInbox: true });
    }
    return undefined;
  });
  await page.goto(`/s/${FAMILY}/tasks/${filed.id}`);
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  await sheet.getByRole('button', { name: 'History' }).click();
  const history = sheet.getByRole('region', { name: 'Task history' });
  await expect(history.getByText('Version 1 · Event')).toBeVisible();
  await history.getByRole('button', { name: 'Restore as event, version 1' }).click();
  const confirm = page.getByRole('dialog', { name: 'Restore as event?' });
  await expect(confirm).toContainText('Restores as event and moves it to the Inbox');
  await confirm.getByRole('button', { name: 'Restore' }).click();
  const toast = page.getByRole('status').filter({ hasText: 'Restored as event in the Inbox' });
  await expect(toast).toBeVisible();
  expect(JSON.parse(restored)).toEqual({ baseVersion: 2 });
  await toast.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/inbox/items/${filed.id}$`));
});
