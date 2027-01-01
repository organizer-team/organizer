import { expect, test, type Page } from '@playwright/test';
import { e2eEvent, e2eTask, FAMILY, mockApi, mockOidc, pushStream, signedIn } from './mock.ts';

// Agenda, Calendar and the event card (plan section 5, step 5) against the mocked API (state kept
// across reloads) and a mocked live stream. The browser runs in UTC, like the mocked events.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const today = () => new Date().toISOString().slice(0, 10);
const dayLabel = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  const w = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const m = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${w}, ${d.getUTCDate()} ${m}`;
};
/** One hour of the time grid in px (`HOUR_PX`). */
const HOUR = 48;

/** The y of a time of day inside a day column of the Week grid. */
async function columnPoint(page: Page, date: string, hour: number) {
  const column = page.getByRole('group', { name: dayLabel(date) });
  const box = await column.boundingBox();
  if (!box) throw new Error('no column');
  return { x: box.x + box.width / 2, y: box.y + hour * HOUR };
}

test('complete a task in Agenda, then Undo', async ({ page }) => {
  const api = await mockApi(page, {
    tasks: [{ ...e2eTask(1, 'Water the plants'), dueDate: today() }],
  });
  await page.goto(`/s/${FAMILY}/agenda`);
  const today_ = page.getByRole('region', { name: 'Today' });
  const box = today_.getByRole('checkbox', { name: 'Done: Water the plants' });
  await box.check();
  await expect(box).toBeChecked();
  await expect.poll(() => api.writes.at(-1)?.body).toMatchObject({ status: 'done' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => api.writes.at(-1)?.body).toMatchObject({ status: 'todo' });
  await expect(box).not.toBeChecked();
});

test('create an event by dragging in Week view and see it in Agenda', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto(`/s/${FAMILY}/calendar?view=week`);
  await expect(page.getByRole('group', { name: dayLabel(today()) })).toBeVisible();
  const from = await columnPoint(page, today(), 10);
  await page.mouse.move(from.x, from.y + 2);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + HOUR / 2, { steps: 3 });
  await page.mouse.move(from.x, from.y + HOUR + 2, { steps: 3 });
  await page.mouse.up();
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start time')).toHaveValue('10:00');
  await expect(panel.getByLabel('End time')).toHaveValue('11:00');
  await panel.getByRole('textbox', { name: 'Title' }).fill('Planning');
  await panel.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect.poll(() => api.events.length).toBe(1);
  expect(api.writes.at(-1)?.body).toMatchObject({
    title: 'Planning',
    timezone: 'UTC',
    startLocal: `${today()}T10:00`,
    endLocal: `${today()}T11:00`,
  });
  await page.goto(`/s/${FAMILY}/agenda`);
  await expect(
    page.getByRole('region', { name: 'Today' }).getByRole('link', { name: 'Planning' }),
  ).toBeVisible();
});

test('move a recurring event: "Only this event"', async ({ page }) => {
  const d = today();
  const api = await mockApi(page, {
    events: [e2eEvent(1, 'Standup', `${d}T09:00`, `${d}T10:00`, 'FREQ=WEEKLY')],
  });
  await page.goto(`/s/${FAMILY}/calendar?view=week&date=${d}`);
  const block = page.getByRole('button', { name: /^Standup\s*,\s*09:00/ });
  await expect(block).toBeVisible();
  const box = await block.boundingBox();
  if (!box) throw new Error('no event');
  await page.mouse.move(box.x + box.width / 2, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 8 + HOUR / 2, { steps: 3 });
  await page.mouse.move(box.x + box.width / 2, box.y + 8 + HOUR, { steps: 3 });
  await page.mouse.up();
  const dialog = page.getByRole('dialog', { name: 'Change a repeating event' });
  await dialog.getByRole('button', { name: 'Only this event' }).click();
  await expect.poll(() => api.writes.at(-1)?.path).toContain('/occurrences/');
  expect(api.writes.at(-1)?.body).toMatchObject({
    scope: 'this',
    startLocal: `${d}T10:00`,
    endLocal: `${d}T11:00`,
  });
  await expect(
    page.getByRole('button', { name: /^Standup\s*,\s*10:00\s*–\s*11:00/ }),
  ).toBeVisible();
});

test('switch to Month and Day, reload: the view is kept', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/s/${FAMILY}/calendar`);
  await expect(page.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Month', exact: true }).click();
  await expect(page).toHaveURL(/view=month/);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Month', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.getByRole('button', { name: 'Day', exact: true }).click();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Day', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // the stored view without ?view
  await page.goto(`/s/${FAMILY}/calendar`);
  await expect(page.getByRole('button', { name: 'Day', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('a live event change appears in the Calendar', async ({ page }) => {
  const d = today();
  const api = await mockApi(page, { events: [e2eEvent(1, 'Gym', `${d}T18:00`, `${d}T19:00`)] });
  await page.goto(`/s/${FAMILY}/calendar?view=week&date=${d}`);
  await expect(page.getByRole('status', { name: 'Live updates: connected' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Gym\s*,\s*18:00/ })).toBeVisible();
  Object.assign(api.events[0]!, { title: 'Gym class', version: 2 });
  await pushStream(page, {
    type: 'event.updated',
    id: api.events[0]!.id,
    spaceId: FAMILY,
    version: 2,
  });
  await expect(page.getByRole('button', { name: /^Gym class\s*,\s*18:00/ })).toBeVisible();
});

test('edit one occurrence from the card: "Only this event"', async ({ page }) => {
  const d = today();
  const api = await mockApi(page, {
    events: [e2eEvent(1, 'Standup', `${d}T09:00`, `${d}T10:00`, 'FREQ=WEEKLY')],
  });
  await page.goto(`/s/${FAMILY}/calendar?view=week&date=${d}`);
  await page.getByRole('button', { name: /^Standup\s*,\s*09:00/ }).click();
  const title = page.getByRole('dialog', { name: 'Event details' }).getByLabel('Title');
  await title.fill('Standup (demo)');
  await title.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Change a repeating event' });
  await dialog.getByRole('button', { name: 'Only this event' }).click();
  await expect.poll(() => api.writes.at(-1)?.path).toContain(`/occurrences/${d}T09%3A00`);
  expect(api.writes.at(-1)?.body).toMatchObject({ scope: 'this', title: 'Standup (demo)' });
});
