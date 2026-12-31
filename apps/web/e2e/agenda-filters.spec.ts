import { expect, test, type Page } from '@playwright/test';
import { e2eEvent, e2eProject, e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// The Agenda against WAgenda.dc.html: the row parts (time, marker and title, meta, the NOW line)
// and each control of the filters panel (Show chips, Tasks assigned to, Projects & areas, Show
// done tasks / past events / tomorrow, Reset). The clock is fixed at 15:30 UTC.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const DAY = '2026-12-22';
const NOW = `${DAY}T15:30:00.000Z`;
const ME = '00000000-0000-4000-8000-0000000000aa';
const ANNA = '00000000-0000-4000-8000-0000000000bb';
const JAN = '00000000-0000-4000-8000-0000000000cc';

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.clock.setFixedTime(new Date(NOW));
});

async function openAgenda(page: Page) {
  const queries: URLSearchParams[] = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (/\/api\/spaces\/[^/]+\/agenda$/.test(u.pathname)) queries.push(u.searchParams);
  });
  const api = await mockApi(page, {
    now: NOW,
    members: [
      { userId: ME, name: 'Alex Morgan', email: 'a@x.test', avatarUrl: null, role: 'owner' },
      { userId: ANNA, name: 'Anna', email: 'n@x.test', avatarUrl: null, role: 'editor' },
    ],
    formerMembers: [
      {
        userId: JAN,
        name: 'Jan de Vries',
        email: 'j@x.test',
        avatarUrl: null,
        leftAt: '2026-12-01T00:00:00Z',
      },
    ],
    projects: [{ ...e2eProject(1, 'Move to Rotterdam-Zuid'), deadline: DAY }],
    events: [
      e2eEvent(1, 'Stand-up', `${DAY}T09:00`, `${DAY}T09:30`),
      e2eEvent(2, 'Viewing: Hillevliet 14', `${DAY}T15:00`, `${DAY}T16:00`),
    ],
    tasks: [
      {
        ...e2eTask(1, 'Water the plants'),
        dueDate: DAY,
        status: 'done',
        completedAt: `${DAY}T08:40:00.000Z`,
        completedBy: ME,
      },
      { ...e2eTask(2, 'Draft holiday packing list'), dueDate: DAY, home: 'resources' },
    ],
  });
  await page.goto(`/s/${FAMILY}/agenda`);
  await expect(page.getByRole('region', { name: 'Today' })).toBeVisible();
  const last = () => queries.at(-1);
  return { api, last };
}

test('Agenda header and row parts', async ({ page }) => {
  await openAgenda(page);
  await expect(page.getByText('Tuesday 22 December')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New event' })).toHaveCount(0);
  await expect(page.getByLabel('Add task for today')).toHaveCount(0);
  const today = page.getByRole('region', { name: 'Today' });
  await expect(today.getByRole('heading')).toHaveText(/Today · Tue\s22\sDec/i);
  const row = (title: string) => today.getByRole('listitem').filter({ hasText: title });
  await expect(row('Stand-up').locator('[data-part="time"]')).toHaveText('09:00–09:30');
  await expect(row('Stand-up').locator('[data-part="meta"]')).toHaveText('Ended');
  await expect(row('Stand-up').locator('[data-part="bar"]')).toBeVisible();
  await expect(row('Viewing: Hillevliet 14').locator('[data-part="meta"]')).toHaveText(
    // no home chip for an event in the Calendar or a task in Tasks (2026-12-29)
    'Now',
  );
  await expect(row('Water the plants').locator('[data-part="time"]')).toHaveText('08:40');
  await expect(row('Water the plants').locator('[data-part="meta"]')).toHaveText('Done by you');
  await expect(row('Water the plants').getByRole('link')).toHaveClass(/line-through/);
  await expect(row('Draft holiday packing list').locator('[data-part="time"]')).toHaveText('Today');
  await expect(row('Draft holiday packing list').locator('[data-part="meta"]')).toHaveText(
    'Resources',
  );
  await expect(
    row('Move to Rotterdam-Zuid').getByRole('img', { name: 'Project deadline' }),
  ).toBeVisible();
  await expect(today.locator('[data-now-line]')).toHaveText('NOW 15:30');
  await expect(page.getByRole('region', { name: 'Now' })).toContainText('ends in 30 min');
  await expect(page.getByText('That’s everything up to tomorrow.')).toBeVisible();
});

test('Agenda filters: Show chips', async ({ page }) => {
  const { last } = await openAgenda(page);
  const panel = page.getByRole('complementary', { name: 'Filters' });
  const today = page.getByRole('region', { name: 'Today' });
  await panel.getByRole('button', { name: /Events/ }).click();
  await expect.poll(() => last()?.get('types')).toBe('tasks,deadlines');
  await expect(today.getByText('Stand-up')).toHaveCount(0);
  await panel.getByRole('button', { name: /Project deadlines/ }).click();
  await expect.poll(() => last()?.get('types')).toBe('tasks');
  await expect(panel.getByRole('button', { name: /Tasks/ })).toBeDisabled();
});

test('Agenda filters: Tasks assigned to', async ({ page }) => {
  const { last } = await openAgenda(page);
  const panel = page.getByRole('complementary', { name: 'Filters' });
  await expect(panel.getByRole('checkbox', { name: 'Jan de Vries · former' })).toBeChecked();
  await panel.getByRole('checkbox', { name: 'Anna' }).uncheck();
  await expect.poll(() => last()?.get('assignees')).toBe(`me,unassigned,${JAN}`);
  await panel.getByRole('checkbox', { name: 'Unassigned' }).uncheck();
  await expect.poll(() => last()?.get('assignees')).toBe(`me,${JAN}`);
  await panel.getByRole('checkbox', { name: 'Jan de Vries · former' }).uncheck();
  await expect.poll(() => last()?.get('assignees')).toBe('me');
  await expect(panel.getByRole('checkbox', { name: 'Me', exact: true })).toBeDisabled();
});

test('Agenda filters: Projects & areas', async ({ page }) => {
  const { last } = await openAgenda(page);
  const panel = page.getByRole('complementary', { name: 'Filters' });
  await panel.getByRole('button', { name: 'Projects and areas: All' }).click();
  await panel.getByRole('checkbox', { name: 'Move to Rotterdam-Zuid' }).check();
  await expect.poll(() => last()?.get('links')).toBe('00000000-0000-4000-8000-000000001001');
  await expect(
    panel.getByRole('button', { name: 'Projects and areas: Move to Rotterdam-Zuid' }),
  ).toBeVisible();
  await panel.getByRole('checkbox', { name: 'All' }).check();
  await expect.poll(() => last()?.get('links')).toBeNull();
});

test('Agenda filters: done, past, tomorrow, Reset, kept after a reload', async ({ page }) => {
  const { last } = await openAgenda(page);
  const panel = page.getByRole('complementary', { name: 'Filters' });
  const today = page.getByRole('region', { name: 'Today' });
  await panel.getByRole('checkbox', { name: 'Show done tasks' }).uncheck();
  await expect.poll(() => last()?.get('showDone')).toBe('false');
  await expect(today.getByText('Water the plants')).toHaveCount(0);
  await panel.getByRole('checkbox', { name: 'Show past events' }).uncheck();
  await expect.poll(() => last()?.get('showPast')).toBe('false');
  await expect(today.getByText('Stand-up')).toHaveCount(0);
  await panel.getByRole('checkbox', { name: 'Show tomorrow' }).uncheck();
  await expect.poll(() => last()?.get('showTomorrow')).toBe('false');
  await expect(page.getByRole('region', { name: 'Tomorrow' })).toHaveCount(0);
  await page.reload();
  await expect(panel.getByRole('checkbox', { name: 'Show done tasks' })).not.toBeChecked();
  await panel.getByRole('button', { name: 'Reset' }).click();
  await expect(panel.getByRole('checkbox', { name: 'Show done tasks' })).toBeChecked();
  await expect.poll(() => last()?.get('showDone')).toBeNull();
  await expect(page.getByRole('region', { name: 'Tomorrow' })).toBeVisible();
});
