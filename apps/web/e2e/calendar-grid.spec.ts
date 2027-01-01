import { expect, test, type Locator, type Page } from '@playwright/test';
import { e2eAllDayEvent, e2eEvent, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// The Calendar grid (2026-12-30): timed events over several days split by day, the draft frame
// that stays and follows the panel, the docked side panel, create / move / resize in the All day
// row and Month. Fixed dates (the week of Wed 2030-01-16, Monday start), the browser in UTC.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const HOUR = 48;
const WEEK = `/s/${FAMILY}/calendar?view=week&date=2030-01-16`;
const MONTH = `/s/${FAMILY}/calendar?view=month&date=2030-01-16`;
const label = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  const w = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const m = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${w}, ${d.getUTCDate()} ${m}`;
};

async function box(l: Locator) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not visible');
  return b;
}
/** A mouse drag in small steps (the app sees every move). */
async function mouseDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
const mid = (b: { x: number; y: number; width: number; height: number }) => ({
  x: b.x + b.width / 2,
  y: b.y + b.height / 2,
});

test('drag to create: the frame stays docked beside the panel, follows the times, then the event', async ({
  page,
}) => {
  const api = await mockApi(page);
  await page.goto(WEEK);
  const wed = page.getByRole('group', { name: label('2030-01-16') });
  const col = await box(wed);
  await mouseDrag(
    page,
    { x: col.x + col.width / 2, y: col.y + 10 * HOUR + 2 },
    { x: col.x + col.width / 2, y: col.y + 11 * HOUR + 2 },
  );
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start time')).toHaveValue('10:00');
  // docked on the right: no scrim, the grid narrower and beside it
  await expect(panel).toHaveAttribute('data-docked-panel', '');
  await expect(page.getByTestId('sheet-scrim')).toHaveCount(0);
  const p = await box(panel);
  expect(p.x).toBeGreaterThan((await box(wed)).x + (await box(wed)).width);
  const frame = wed.getByTestId('create-draft');
  await expect(frame).toBeVisible();
  expect(Math.round((await box(frame)).height)).toBe(HOUR);
  await panel.getByLabel('End time').fill('12:30');
  await expect.poll(async () => Math.round((await box(frame)).height)).toBe(2.5 * HOUR);
  await panel.getByRole('textbox', { name: 'Title' }).fill('Planning');
  await panel.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect.poll(() => api.events.length).toBe(1);
  expect(api.writes.at(-1)?.body).toMatchObject({
    title: 'Planning',
    startLocal: '2030-01-16T10:00',
    endLocal: '2030-01-16T12:30',
  });
  await expect(page.getByRole('button', { name: /^Planning\s*,\s*10:00/ })).toBeVisible();
  await expect(page.getByTestId('create-draft')).toHaveCount(0);
});

test('Tue 17:45 – Wed 00:45 shows two segments and nothing in All day', async ({ page }) => {
  await mockApi(page, {
    events: [e2eEvent(1, 'Late show', '2030-01-15T17:45', '2030-01-16T00:45')],
  });
  await page.goto(WEEK);
  const first = page.getByRole('button', {
    name: /^Late show\s*,\s*17:45 ↦ ends Wed\s00:45/,
  });
  const second = page.getByRole('button', { name: /^Late show\s*,\s*from Tue\s17:45/ });
  await expect(first).toBeVisible();
  await expect(second).toBeAttached();
  await expect(
    page.getByRole('group', { name: label('2030-01-15') }).getByRole('button', { name: /Late/ }),
  ).toHaveCount(1);
  await expect(
    page.getByRole('group', { name: label('2030-01-16') }).getByRole('button', { name: /Late/ }),
  ).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'All day' }).getByRole('button')).toHaveCount(0);
});

test('create one-day and three-day all-day events from the All day row', async ({ page }) => {
  const api = await mockApi(page);
  await page.goto(WEEK);
  const list = (d: string) => page.getByRole('list', { name: `Tasks ${label(d)}` });
  await list('2030-01-16').click();
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByRole('checkbox', { name: 'All day' })).toBeChecked();
  const band = page.getByRole('region', { name: 'All day' });
  await expect(band.getByTestId('create-draft')).toBeVisible();
  await panel.getByRole('textbox', { name: 'Title' }).fill('Holiday');
  await panel.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      allDay: true,
      startDate: '2030-01-16',
      endDate: '2030-01-16',
    });
  await panel.getByRole('button', { name: 'Close event' }).click();
  await expect(panel).toBeHidden();
  await mouseDrag(page, mid(await box(list('2030-01-17'))), mid(await box(list('2030-01-19'))));
  const next = page.getByRole('dialog', { name: 'Event details' });
  await expect(next.getByLabel('End date')).toHaveAttribute('data-value', '2030-01-19');
  // the draft bar spans the three days and stays while the panel is open
  const draft = band.getByTestId('create-draft');
  expect((await box(draft)).width).toBeGreaterThan(2.5 * (await box(list('2030-01-17'))).width);
  await next.getByRole('textbox', { name: 'Title' }).fill('Trip');
  await next.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      title: 'Trip',
      allDay: true,
      startDate: '2030-01-17',
      endDate: '2030-01-19',
    });
  await expect(band.getByRole('button', { name: /^Trip\s*,\s*all day/ })).toBeVisible();
});

test('create one-day and three-day all-day events from Month; no text gets selected', async ({
  page,
}) => {
  const api = await mockApi(page);
  await page.goto(MONTH);
  const day = (d: string) => page.getByRole('group', { name: label(d) });
  await day('2030-01-22').click();
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start date')).toHaveAttribute('data-value', '2030-01-22');
  await panel.getByRole('textbox', { name: 'Title' }).fill('Dentist');
  await panel.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      allDay: true,
      startDate: '2030-01-22',
      endDate: '2030-01-22',
    });
  await panel.getByRole('button', { name: 'Close event' }).click();
  await expect(panel).toBeHidden();
  await mouseDrag(page, mid(await box(day('2030-01-08'))), mid(await box(day('2030-01-10'))));
  const next = page.getByRole('dialog', { name: 'Event details' });
  await expect(next.getByLabel('End date')).toHaveAttribute('data-value', '2030-01-10');
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toBe('');
  await next.getByRole('textbox', { name: 'Title' }).fill('Conference');
  await next.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startDate: '2030-01-08',
      endDate: '2030-01-10',
    });
});

test('Month: move a bar to the next week, resize its end; move a timed event, times kept', async ({
  page,
}) => {
  const api = await mockApi(page, {
    events: [
      e2eAllDayEvent(1, 'Trip', '2030-01-17', '2030-01-18'),
      e2eEvent(2, 'Dentist', '2030-01-15T09:00', '2030-01-15T10:00'),
    ],
  });
  await page.goto(MONTH);
  const day = (d: string) => page.getByRole('group', { name: label(d) });
  const bar = page.getByRole('button', { name: /^Trip\s*,\s*all day/ });
  const b = await box(bar);
  const target = await box(day('2030-01-24'));
  await mouseDrag(
    page,
    { x: b.x + 30, y: b.y + b.height / 2 },
    { x: target.x + 30, y: target.y + 40 },
  );
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startDate: '2030-01-24',
      endDate: '2030-01-25',
    });
  const moved = await box(page.getByRole('button', { name: /^Trip\s*,\s*all day/ }));
  const sat = await box(day('2030-01-26'));
  await mouseDrag(
    page,
    { x: moved.x + moved.width - 3, y: moved.y + moved.height / 2 },
    { x: sat.x + sat.width / 2, y: moved.y + moved.height / 2 },
  );
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startDate: '2030-01-24',
      endDate: '2030-01-26',
    });
  const entry = page.getByRole('button', { name: /Dentist/ });
  await mouseDrag(page, mid(await box(entry)), mid(await box(day('2030-01-17'))));
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startLocal: '2030-01-17T09:00',
      endLocal: '2030-01-17T10:00',
    });
});

test('Week All day row: move a bar and resize its start', async ({ page }) => {
  const api = await mockApi(page, {
    events: [e2eAllDayEvent(1, 'Trip', '2030-01-16', '2030-01-17')],
  });
  await page.goto(WEEK);
  const list = (d: string) => page.getByRole('list', { name: `Tasks ${label(d)}` });
  const bar = page.getByRole('button', { name: /^Trip\s*,\s*all day/ });
  const b = await box(bar);
  const fri = await box(list('2030-01-18'));
  const wed = await box(list('2030-01-16'));
  // grabbed on Wednesday, dropped on Friday: two days later
  await mouseDrag(
    page,
    { x: wed.x + wed.width / 2, y: b.y + b.height / 2 },
    { x: fri.x + fri.width / 2, y: b.y + b.height / 2 },
  );
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startDate: '2030-01-18',
      endDate: '2030-01-19',
    });
  const m = await box(page.getByRole('button', { name: /^Trip\s*,\s*all day/ }));
  const tue = await box(list('2030-01-15'));
  await mouseDrag(
    page,
    { x: m.x + 3, y: m.y + m.height / 2 },
    { x: tue.x + tue.width / 2, y: m.y + m.height / 2 },
  );
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startDate: '2030-01-15',
      endDate: '2030-01-19',
    });
});
