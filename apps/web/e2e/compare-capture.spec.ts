import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { startRelay, type Relay } from './collab-relay.ts';
import {
  FAMILY,
  e2eArea,
  e2eDocument,
  e2eEvent,
  e2eInbox,
  e2eProject,
  e2eTask,
  mockApi,
  mockOidc,
  signedIn,
} from './mock.ts';

// Captures the app side of the mockup comparison pairs (docs/design/compare/<screen>.app.png) from
// the mocked API. Not a test: skipped unless COMPARE_CAPTURE=1 (see docs/design/compare/README.md).
test.skip(!process.env.COMPARE_CAPTURE, 'set COMPARE_CAPTURE=1 to capture the comparison shots');
test.use({ locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1440, height: 900 } });
test.describe.configure({ mode: 'serial' });

const OUT = resolve(import.meta.dirname, '../../../docs/design/compare');
const NOW = '2026-12-22T10:00:00.000Z';
const TODAY = NOW.slice(0, 10);
const S = `/s/${FAMILY}`;
const projects = [
  { ...e2eProject(1, 'Move to Rotterdam-Zuid'), deadline: '2027-02-20' },
  e2eProject(2, 'Kitchen shelves'),
];
const areas = [e2eArea(1, 'Home'), e2eArea(2, 'Finances')];
const tasks = [
  { ...e2eTask(1, 'Shortlist three flats'), dueDate: '2026-12-20' },
  { ...e2eTask(2, 'Book viewing at Hillevliet'), dueDate: TODAY },
  e2eTask(3, 'Give notice to landlord'),
];
const ts = '2026-12-20T09:00:00.000Z';
const purge = '2027-01-19T09:00:00.000Z';
const hit = (n: number, type: string, title: string, extra: Record<string, unknown> = {}) => ({
  type,
  id: `00000000-0000-4000-8000-0000000090${String(n).padStart(2, '0')}`,
  spaceId: FAMILY,
  spaceName: 'Family',
  title,
  home: 'inbox',
  folderId: null,
  homePath: [],
  archived: false,
  ...extra,
});
const events = [e2eEvent(1, 'Viewing: Hillevliet 14', `${TODAY}T18:00`, `${TODAY}T18:45`)];

let relay: Relay;
test.beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  relay = await startRelay();
});
test.afterAll(async () => {
  await relay.stop();
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await signedIn(page);
  await mockOidc(page);
  await page.addInitScript((id) => localStorage.setItem('organizer.lastSpaceId', id), FAMILY);
  await mockApi(page, {
    familyRole: 'owner',
    now: NOW,
    projects,
    areas,
    tasks,
    events,
    relay,
    inbox: e2eInbox(),
    documents: [e2eDocument(1, 'Moving checklist')],
    archive: [
      {
        type: 'project',
        id: '00000000-0000-4000-8000-000000008000',
        title: 'Kitchen renovation 2025',
        archivedAt: ts,
        archivedBy: null,
      },
      {
        type: 'document',
        id: '00000000-0000-4000-8000-000000008001',
        title: 'Wedding seating plan',
        archivedAt: ts,
        archivedBy: null,
      },
      {
        type: 'task',
        id: '00000000-0000-4000-8000-000000008004',
        title: 'Find a flatmate',
        archivedAt: ts,
        archivedBy: null,
      },
    ],
    trash: [
      {
        type: 'document',
        id: '00000000-0000-4000-8000-000000008002',
        title: 'Old packing list',
        deletedAt: ts,
        deletedBy: null,
        purgeAt: purge,
      },
      {
        type: 'task',
        id: '00000000-0000-4000-8000-000000008003',
        title: 'Call the plumber',
        deletedAt: ts,
        deletedBy: null,
        purgeAt: purge,
      },
    ],
    search: [
      hit(1, 'document', 'Flat viewing checklist', { home: 'resources' }),
      hit(2, 'task', 'Shortlist three flats', { dueDate: '2026-12-20', done: false }),
      hit(3, 'project', 'Move to Rotterdam-Zuid', { home: 'project' }),
      hit(4, 'document', 'Moving budget notes', {
        snippet: { text: 'deposit for the new flat is two months', match: [20, 24] },
      }),
      hit(5, 'task', 'Find a flatmate', { archived: true, dueDate: null, done: false }),
    ],
    resources: [
      {
        ...e2eArea(9, 'Recipes'),
        entry: 'folder',
        id: '00000000-0000-4000-8000-000000008010',
        parentId: null,
        folderCount: 0,
        itemCount: 0,
      },
      {
        ...e2eArea(10, 'Manuals'),
        entry: 'folder',
        id: '00000000-0000-4000-8000-000000008011',
        parentId: null,
        folderCount: 0,
        itemCount: 0,
      },
    ],
  });
});

async function shot(
  page: Page,
  path: string,
  heading: string | RegExp,
  name: string,
  then?: () => Promise<void>,
) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: heading }).first()).toBeVisible();
  if (then) await then();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/${name}.app.png`, animations: 'disabled', caret: 'hide' });
}

test('capture', async ({ page }) => {
  await shot(page, `${S}/tasks`, 'Tasks', 'tasks');
  await shot(page, `${S}/tasks/${tasks[1]!.id}`, 'Tasks', 'task-sheet');
  await shot(page, `${S}/tasks/${tasks[1]!.id}`, 'Tasks', 'task-repeat', async () => {
    await page.getByRole('button', { name: 'Repeat: Does not repeat' }).click();
    await expect(page.getByRole('radio', { name: 'Weekly' })).toBeVisible();
  });
  await shot(page, `${S}/agenda`, 'Agenda', 'agenda');
  await shot(page, '/settings/appearance', /settings/i, 'settings');
  await shot(page, `${S}/resources`, 'Resources', 'resources');
  await shot(page, `${S}/inbox`, 'Inbox', 'add-menu', async () => {
    await page.getByRole('button', { name: /^New/ }).first().click();
    await expect(page.getByRole('menu')).toBeVisible();
  });
  await shot(page, `${S}/inbox`, 'Inbox', 'inbox');
  await shot(page, `${S}/projects/${projects[0]!.id}`, 'Move to Rotterdam-Zuid', 'project');
  await shot(page, `${S}/areas/${areas[0]!.id}`, 'Home', 'area');
  await shot(page, `${S}/projects`, 'Projects', 'projects');
  await shot(page, `${S}/areas`, 'Areas', 'areas');
  await shot(page, `${S}/calendar`, /\d{4}$/, 'calendar');
  await shot(page, `${S}/archive`, 'Archive', 'archive');
  await shot(page, `${S}/trash`, 'Trash', 'trash');
  await shot(page, '/settings/profile', /settings/i, 'settings-profile');
  await shot(page, `${S}/inbox`, 'Inbox', 'search', async () => {
    await page
      .getByRole('button', { name: /^Search/ })
      .first()
      .click();
    await page.getByRole('combobox', { name: 'Search' }).fill('flat');
    await expect(page.getByText('Shortlist three flats').first()).toBeVisible();
  });
  await shot(page, `${S}/inbox`, 'Inbox', 'spaces', async () => {
    await page
      .getByRole('button', { name: /Family/ })
      .first()
      .click();
    await expect(page.getByRole('menu')).toBeVisible();
  });
  await page.goto(`${S}/documents/00000000-0000-4000-8000-000000005001`);
  const text = page.getByRole('combobox', { name: 'Document text' });
  await expect(page.getByRole('status', { name: 'Connection: Connected' })).toBeVisible();
  await text.click();
  await page.keyboard.type('Boxes, tape, labels. Book the van for Saturday.');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/editor.app.png`, animations: 'disabled', caret: 'hide' });
});

// Wide windows (2026-12-27): the same screens at 1920 × 1080, `<screen>.app-1920.png` (no mockup).
test('capture at 1920 px', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const wide = async (path: string, heading: string | RegExp, name: string) => {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1, name: heading }).first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({
      path: `${OUT}/${name}.app-1920.png`,
      animations: 'disabled',
      caret: 'hide',
    });
  };
  await wide(`${S}/inbox`, 'Inbox', 'inbox');
  await wide(`${S}/agenda`, 'Agenda', 'agenda');
  await wide(`${S}/tasks`, 'Tasks', 'tasks');
  await wide(`${S}/projects`, 'Projects', 'projects');
  await wide(`${S}/projects/${projects[0]!.id}`, 'Move to Rotterdam-Zuid', 'project');
  await wide('/settings/appearance', /settings/i, 'settings');
  await wide(`${S}/resources`, 'Resources', 'resources');
  await wide(`${S}/calendar`, /\d{4}$/, 'calendar');
  await page.goto(`${S}/documents/00000000-0000-4000-8000-000000005001`);
  await expect(page.getByRole('status', { name: 'Connection: Connected' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: `${OUT}/editor.app-1920.png`,
    animations: 'disabled',
    caret: 'hide',
  });
});

test('capture sign-in', async ({ browser }) => {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
    timezoneId: 'UTC',
  });
  await page.clock.setFixedTime(new Date(NOW));
  await mockOidc(page);
  await page.goto('/signin');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${OUT}/sign-in.app.png`, animations: 'disabled', caret: 'hide' });
  await page.close();
});
