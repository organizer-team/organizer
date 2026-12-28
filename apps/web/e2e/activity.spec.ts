import { expect, test, type Page } from '@playwright/test';
import { API, APP, e2eTask, FAMILY, mockApi, mockOidc, signedIn, type ApiState } from './mock.ts';

// Activity (ADR-028): completions made in Agenda appear in the feed today and are undone from it; the
// feed loads the next page when scrolled. `GET /api/activity` is mocked here from the mock API's
// state (routine completions from the completion log, a one-off completion while the task is done).
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const today = () => new Date().toISOString().slice(0, 10);
const ME = { id: '00000000-0000-4000-8000-0000000000aa', name: 'Alex Morgan', avatarUrl: null };
const cors = {
  'Access-Control-Allow-Origin': APP,
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
};

/** Answers `GET /api/activity` from the state (or from `filler`, 100 entries per page). */
async function mockActivity(page: Page, state: ApiState, filler: Record<string, unknown>[] = []) {
  const doneAt = new Map<string, string>();
  await page.route(`${API}/api/activity**`, async (route) => {
    const url = new URL(route.request().url());
    const entries: Record<string, unknown>[] = [];
    for (const t of state.tasks) {
      const id = String(t.id);
      const target = { type: 'task', id, title: t.title, state: 'live' };
      const common = { actors: [ME], spaceId: FAMILY, spaceName: 'Family', target };
      const log = (t.completionLog ?? []) as Record<string, unknown>[];
      log.forEach((c, i) => {
        const latest = i === 0 && c.taskVersion === t.version;
        entries.push({
          ...common,
          id: `c:${String(c.id)}`,
          kind: 'completion',
          at: c.completedAt,
          details: {
            isRoutine: true,
            dueDate: c.dueDate,
            nextDueDate: c.nextDueDate,
            completionId: c.id,
          },
          undo: latest
            ? { kind: 'routine', taskId: id, completionId: c.id, baseVersion: t.version }
            : null,
          undoBlockedByLater: i > 0,
        });
      });
      if (!t.repeatRule && t.status === 'done') {
        if (!doneAt.has(id)) doneAt.set(id, new Date().toISOString());
        entries.push({
          ...common,
          id: `r:${3000 + entries.length}`,
          kind: 'completion',
          at: doneAt.get(id),
          details: { isRoutine: false, dueDate: t.dueDate ?? null, nextDueDate: null },
          undo: { kind: 'task', taskId: id, baseVersion: t.version, status: 'todo' },
          undoBlockedByLater: false,
        });
      } else doneAt.delete(id);
    }
    entries.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const all = [...entries, ...filler];
    const from = Number(url.searchParams.get('cursor') ?? 0);
    const items = all.slice(from, from + 100);
    await route.fulfill({
      status: 200,
      headers: { ...cors, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items,
        nextCursor: from + 100 < all.length ? String(from + 100) : null,
      }),
    });
  });
}

test('complete a one-off task and a routine, see both today, undo each from Activity', async ({
  page,
}) => {
  const api = await mockApi(page, {
    tasks: [
      {
        ...e2eTask(1, 'Water the plants'),
        dueDate: today(),
        repeatRule: 'FREQ=DAILY',
        repeatStart: today(),
      },
      { ...e2eTask(2, 'Call the bike shop'), dueDate: today() },
    ],
  });
  await mockActivity(page, api);
  const [routine, once] = api.tasks as [Record<string, unknown>, Record<string, unknown>];

  await page.goto(`/s/${FAMILY}/agenda`);
  const agendaToday = page.getByRole('region', { name: 'Today' });
  await agendaToday.getByRole('checkbox', { name: 'Done: Water the plants' }).check();
  await expect.poll(() => routine.dueDate).not.toBe(today());
  await agendaToday.getByRole('checkbox', { name: 'Done: Call the bike shop' }).check();
  await expect.poll(() => once.status).toBe('done');

  await page.getByRole('link', { name: 'Activity' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/activity$`));
  const day = page.getByRole('region', { name: /^Today/ });
  await expect(day.getByText('Water the plants')).toBeVisible();
  await expect(day.getByText('Call the bike shop')).toBeVisible();

  // undo the routine completion: the due date is back to today
  await day.getByRole('button', { name: 'Undo completion of Water the plants' }).click();
  await expect(page.getByText('Completion undone')).toBeVisible();
  await expect.poll(() => routine.dueDate).toBe(today());
  await expect(day.getByText('Water the plants')).toBeHidden();

  // undo the one-off completion: PATCH back to To do
  await day.getByRole('button', { name: 'Undo completion of Call the bike shop' }).click();
  await expect.poll(() => once.status).toBe('todo');
  expect(api.writes.at(-1)).toMatchObject({
    method: 'PATCH',
    body: { status: 'todo' },
  });
  await expect(page.getByText('Nothing completed yet.')).toBeVisible();
});

test('scrolling loads the next page of the feed', async ({ page }) => {
  const api = await mockApi(page);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const filler = Array.from({ length: 150 }, (_, i) => ({
    id: `r:${i + 1}`,
    kind: 'completion',
    at: new Date(Date.parse(`${yesterday}T20:00:00Z`) - i * 60_000).toISOString(),
    actors: [ME],
    spaceId: FAMILY,
    spaceName: 'Family',
    target: {
      type: 'task',
      id: `00000000-0000-4000-8000-${String(9000 + i).padStart(12, '0')}`,
      title: `Filler ${i + 1}`,
      state: 'live',
    },
    details: { isRoutine: false, dueDate: null, nextDueDate: null },
    undo: null,
    undoBlockedByLater: false,
  }));
  await mockActivity(page, api, filler);
  await page.goto(`/s/${FAMILY}/activity`);
  await expect(page.getByText('Filler 1', { exact: true })).toBeVisible();
  await expect(page.getByText('Filler 150', { exact: true })).toHaveCount(0);
  await page.getByText('Filler 100', { exact: true }).scrollIntoViewIfNeeded();
  await page
    .getByRole('status')
    .filter({ hasText: /Loading earlier activity|everything/ })
    .scrollIntoViewIfNeeded();
  await expect(page.getByText('Filler 150', { exact: true })).toBeAttached();
  await expect(page.getByText('That’s everything')).toBeVisible();
  // one day group across both pages
  await expect(page.getByRole('region', { name: /^Yesterday/ })).toHaveCount(1);
});
