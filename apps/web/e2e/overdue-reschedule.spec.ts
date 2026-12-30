import { expect, test, type Page } from '@playwright/test';
import { API, e2eTask, FAMILY, mockApi, mockOidc, signedIn, type ApiState } from './mock.ts';

// Overdue reschedule (2026-12-30): the "overdue" marker of a task is a button that opens the date
// choices; a choice saves at once with "Moved to … · Undo". Task panel, Agenda Overdue and Tasks
// rows, against the mocked API. The browser runs in UTC, like the mock's dates.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (n: number) => iso(new Date(Date.now() + n * 86_400_000));

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

/** The mocked Agenda without Overdue: answer it from the task state (open tasks due before today). */
async function agendaWithOverdue(page: Page, api: ApiState) {
  await page.route(`${API}/api/spaces/*/agenda*`, async (route) => {
    const overdue = api.tasks
      .filter((t) => !t.done && typeof t.dueDate === 'string' && t.dueDate < day(0))
      .map((t) => ({
        kind: 'task',
        id: t.id,
        title: t.title,
        status: t.status,
        done: false,
        dueDate: t.dueDate,
        completedAt: null,
        completedBy: null,
        isRoutine: Boolean(t.repeatRule),
        assignee: null,
        version: t.version,
        home: 'tasks',
        links: [],
      }));
    await route.fulfill({
      status: 200,
      headers: {
        'Access-Control-Allow-Origin': 'http://localhost:4173',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        now: [],
        overdue,
        overdueTotal: overdue.length,
        today: [],
        tomorrow: [],
        truncated: { today: false, tomorrow: false },
      }),
    });
  });
}

const late = () => ({ ...e2eTask(1, 'Pay the bills'), dueDate: day(-2) });

test('from the task panel: Tomorrow at once, then Undo', async ({ page }) => {
  const api = await mockApi(page, { tasks: [late()] });
  const task = api.tasks[0]!;
  await page.goto(`/s/${FAMILY}/tasks/${String(task.id)}`);
  const panel = page.getByRole('dialog', { name: 'Task details' });
  const overdue = panel.getByRole('button', { name: /^Overdue since .+, reschedule$/ });
  await expect(overdue).toHaveText('overdue');
  await overdue.click();
  await panel
    .getByRole('group', { name: 'Quick choices' })
    .getByRole('button', { name: /^Tomorrow/ })
    .click();
  await expect.poll(() => task.dueDate).toBe(day(1));
  await expect(page.getByText('Moved to Tomorrow')).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Overdue since/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => task.dueDate).toBe(day(-2));
  await expect(panel.getByRole('button', { name: /^Overdue since/ })).toBeVisible();
});

test('from the Agenda Overdue section: one tap, then a day of the calendar', async ({ page }) => {
  const api = await mockApi(page, { tasks: [late()] });
  await agendaWithOverdue(page, api);
  const task = api.tasks[0]!;
  await page.goto(`/s/${FAMILY}/agenda`);
  const section = page.getByRole('region', { name: 'Overdue' });
  await section.getByRole('button', { name: /^Overdue since .+, reschedule$/ }).click();
  const pop = page.getByRole('dialog', { name: 'Reschedule' });
  await expect(pop.getByRole('group', { name: 'Quick choices' })).toBeVisible();
  // the due date is focused in the grid: three days on with the arrow, Enter picks it
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect.poll(() => task.dueDate).toBe(day(1));
  await expect(page.getByText('Moved to Tomorrow')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Overdue' })).toHaveCount(0);
});

test('from a Tasks row: Today in one tap', async ({ page }) => {
  const api = await mockApi(page, { tasks: [late()] });
  const task = api.tasks[0]!;
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByRole('button', { name: /^Overdue since .+, reschedule$/ }).click();
  await page
    .getByRole('dialog', { name: 'Reschedule' })
    .getByRole('button', { name: /^Today/ })
    .click();
  await expect.poll(() => task.dueDate).toBe(day(0));
  await expect(page.getByText('Moved to Today')).toBeVisible();
  const patch = api.writes.at(-1)!;
  expect(patch.body).toEqual({ baseVersion: 1, dueDate: day(0) });
});
