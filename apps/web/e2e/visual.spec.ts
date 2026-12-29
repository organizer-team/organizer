import { expect, test, type Page } from '@playwright/test';
import { expectHeaderAligned } from './layout.ts';
import {
  FAMILY,
  e2eArea,
  e2eEvent,
  e2eInbox,
  e2eProject,
  e2eTask,
  mockApi,
  mockOidc,
  signedIn,
} from './mock.ts';

// Visual snapshots of the shell and the main screens in the default Calm × Light theme
// (`toHaveScreenshot`, e2e/__screenshots__). The data is sample data only; the clock, the zone and
// the locale are fixed so the screens do not change from day to day. Generated with Chromium on a
// Linux development host (CI compares against them); update with `pnpm --filter @organizer/web exec playwright test e2e/visual.spec.ts --update-snapshots`.

const NOW = '2026-12-22T10:00:00.000Z';
const TODAY = NOW.slice(0, 10);
const plus = (n: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const S = `/s/${FAMILY}`;

const projects = [
  {
    ...e2eProject(1, 'Move to Rotterdam-Zuid'),
    description: 'Find a flat, pack and hand over the old one by the end of February.',
    deadline: plus(60),
  },
  { ...e2eProject(2, 'Kitchen shelves'), deadline: plus(20) },
  e2eProject(3, 'Plan summer holiday'),
  e2eProject(4, 'Tax return 2026'),
];
const tasks = [
  { ...e2eTask(1, 'Shortlist three flats'), dueDate: plus(-2) },
  { ...e2eTask(2, 'Book viewing at Hillevliet'), dueDate: TODAY },
  { ...e2eTask(3, 'Order moving boxes'), dueDate: plus(1) },
  e2eTask(4, 'Give notice to landlord'),
  { ...e2eTask(6, 'Renew passport'), dueDate: plus(12) },
  { ...e2eTask(5, 'Compare moving companies'), status: 'in_progress', dueDate: plus(5) },
];
const events = [
  e2eEvent(1, 'School run', `${TODAY}T08:00`, `${TODAY}T08:30`),
  e2eEvent(2, 'Viewing: Hillevliet 14', `${TODAY}T18:00`, `${TODAY}T18:45`),
  e2eEvent(3, 'Swimming lesson', `${plus(1)}T16:00`, `${plus(1)}T17:00`),
];
const areas = [
  e2eArea(1, 'Home'),
  e2eArea(2, 'Finances'),
  e2eArea(3, 'Health'),
  e2eArea(4, 'Kids'),
  e2eArea(5, 'Work'),
];
const ts = '2026-12-20T10:00:00.000Z';
const purge = '2027-01-19T10:00:00.000Z';

test.use({ locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1440, height: 900 } });

async function setup(page: Page) {
  await page.clock.setFixedTime(new Date(NOW));
  await signedIn(page);
  await mockOidc(page);
  await page.addInitScript((id) => localStorage.setItem('organizer.lastSpaceId', id), FAMILY);
  await mockApi(page, {
    familyRole: 'owner',
    now: NOW,
    projects,
    tasks,
    events,
    areas,
    inbox: e2eInbox(),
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
}

async function open(page: Page, path: string, heading: string | RegExp) {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1, name: heading }).first()).toBeVisible();
}

async function snap(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await expect(page).toHaveScreenshot(`${name}.png`, {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixels: 200,
  });
}

test.beforeEach(async ({ page }) => {
  await setup(page);
});

test.describe('shell', () => {
  // the 1440 px shell is the `inbox` snapshot below
  for (const width of [900, 600])
    test(`shell at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await open(page, `${S}/inbox`, 'Inbox');
      await snap(page, `shell-${width}`);
    });
});

test.describe('phone (390 px)', () => {
  // two-line Inbox rows: Type and Ready on line 2, the prefix hint under the capture field
  test('inbox at 390 px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `${S}/inbox`, 'Inbox');
    await snap(page, 'inbox-390');
  });
  // the Filters button instead of the sort, view and filter controls; the home chip only when the
  // home differs from Tasks
  test('tasks at 390 px', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page, `${S}/tasks`, 'Tasks');
    await expect(page.getByRole('button', { name: /^Filters/ })).toBeVisible();
    await snap(page, 'tasks-390');
  });
});

const screens: [string, string, string | RegExp][] = [
  ['inbox', `${S}/inbox`, 'Inbox'],
  ['projects', `${S}/projects`, 'Projects'],
  ['areas', `${S}/areas`, 'Areas'],
  ['project', `${S}/projects/${projects[0]!.id}`, 'Move to Rotterdam-Zuid'],
  ['tasks', `${S}/tasks`, 'Tasks'],
  ['calendar', `${S}/calendar`, /\d{4}$/],
  ['archive', `${S}/archive`, 'Archive'],
  ['trash', `${S}/trash`, 'Trash'],
  ['search', `${S}/search`, 'Search'],
  ['settings', '/settings', /settings/i],
];

test.describe('screens', () => {
  for (const [name, path, heading] of screens)
    test(name, async ({ page }) => {
      await open(page, path, heading);
      await snap(page, name);
    });

  test('task sheet', async ({ page }) => {
    await open(page, `${S}/tasks/${tasks[1]!.id}`, 'Tasks');
    await expect(page.getByRole('dialog', { name: 'Task details' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: /title/i }).first()).toBeVisible();
    await snap(page, 'task-sheet');
  });

  test('agenda with the filters panel', async ({ page }) => {
    // 1440 px: the filters panel is persistent (from 1280 px)
    await open(page, `${S}/agenda`, 'Agenda');
    await expect(page.getByRole('complementary', { name: 'Filters' })).toBeVisible();
    await snap(page, 'agenda');
  });

  test('settings section', async ({ page }) => {
    await open(page, '/settings/appearance', /settings/i);
    await expect(page.getByRole('heading', { level: 2, name: 'Appearance' })).toBeVisible();
    await snap(page, 'settings-appearance');
  });

  test('resources with folder cards', async ({ page }) => {
    await open(page, `${S}/resources`, 'Resources');
    await expect(page.getByText('Recipes').first()).toBeVisible();
    await expect(page.getByText('Manuals').first()).toBeVisible();
    await snap(page, 'resources');
  });

  test('add menu', async ({ page }) => {
    await open(page, `${S}/inbox`, 'Inbox');
    await page.getByRole('button', { name: /^New/ }).first().click();
    await expect(page.getByRole('menu')).toBeVisible();
    await snap(page, 'add-menu');
  });

  test('sign-in', async ({ browser }) => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      locale: 'en-US',
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
    });
    await page.clock.setFixedTime(new Date(NOW));
    await mockOidc(page);
    await page.goto('/signin');
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await snap(page, 'sign-in');
    await page.close();
  });
});

// Wide windows (2026-12-27): the page header and the content share one centred container, so the
// last header action ends at the content's right edge (the document page: e2e/documents.spec.ts).
const wideScreens: [string, string, string | RegExp][] = [
  ['inbox', `${S}/inbox`, 'Inbox'],
  ['agenda', `${S}/agenda`, 'Agenda'],
  ['tasks', `${S}/tasks`, 'Tasks'],
  ['projects', `${S}/projects`, 'Projects'],
  ['project', `${S}/projects/${projects[0]!.id}`, 'Move to Rotterdam-Zuid'],
  ['settings', '/settings', /settings/i],
  ['resources', `${S}/resources`, 'Resources'],
  ['calendar', `${S}/calendar`, /\d{4}$/],
];

test.describe('wide window (1920 px)', () => {
  test.use({ viewport: { width: 1920, height: 1080 } });
  for (const [name, path, heading] of wideScreens)
    test(name, async ({ page }) => {
      await open(page, path, heading);
      if (name === 'agenda')
        await expect(page.getByRole('complementary', { name: 'Filters' })).toBeVisible();
      if (name === 'resources') await expect(page.getByText('Recipes').first()).toBeVisible();
      await snap(page, `${name}-1920`);
    });
});

test.describe('header aligned with the content', () => {
  for (const width of [1440, 1920])
    for (const [name, path, heading] of wideScreens)
      test(`${name} at ${width} px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 1920 ? 1080 : 900 });
        await open(page, path, heading);
        await expectHeaderAligned(page);
      });
});
