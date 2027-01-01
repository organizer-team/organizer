import { expect, test, type Locator, type Page } from '@playwright/test';
import { e2eEvent, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// The event panel's times (2026-12-30, decisions 1, 3, 8): Duration and Same day drive the
// Calendar's draft frame live; an existing event's time change saves at once with one "Moved to …"
// toast and Undo. Fixed dates (the week of Wed 2030-01-16), the browser in UTC.
test.use({ viewport: { width: 1440, height: 900 }, timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const HOUR = 48;
const WEEK = `/s/${FAMILY}/calendar?view=week&date=2030-01-16`;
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
async function mouseDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}
async function chooseDuration(page: Page, panel: Locator, name: string | RegExp) {
  await panel.getByRole('combobox', { name: 'Duration' }).click();
  await page.getByRole('option', { name }).click();
}

test('create: Duration and times move the draft frame live; the event gets them', async ({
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
  await expect(panel.getByRole('checkbox', { name: 'Same day' })).toBeChecked();
  const frame = wed.getByTestId('create-draft');
  await expect(frame).toBeVisible();
  const top = (await box(frame)).y;
  await chooseDuration(page, panel, /^2\sh$/);
  await expect(panel.getByLabel('End time')).toHaveValue('12:00');
  await expect.poll(async () => Math.round((await box(frame)).height)).toBe(2 * HOUR);
  // a later start keeps the duration: the frame moves down, same height
  await panel.getByLabel('Start time').fill('13:00');
  await expect(panel.getByLabel('End time')).toHaveValue('15:00');
  await expect.poll(async () => Math.round((await box(frame)).y - top)).toBe(3 * HOUR);
  expect(Math.round((await box(frame)).height)).toBe(2 * HOUR);
  // a new end shows the arbitrary duration
  await panel.getByLabel('End time').fill('19:45');
  await expect(panel.getByRole('combobox', { name: 'Duration' })).toHaveText(/6\sh\s45/);
  await panel.getByRole('textbox', { name: 'Title' }).fill('Planning');
  await panel.getByRole('textbox', { name: 'Title' }).press('Enter');
  await expect.poll(() => api.events.length).toBe(1);
  expect(api.writes.at(-1)?.body).toMatchObject({
    title: 'Planning',
    startLocal: '2030-01-16T13:00',
    endLocal: '2030-01-16T19:45',
  });
});

test('an existing event: a time change saves at once, one toast, Undo puts it back', async ({
  page,
}) => {
  const api = await mockApi(page, {
    events: [e2eEvent(1, 'Dentist', '2030-01-16T09:00', '2030-01-16T10:00')],
  });
  await page.goto(WEEK);
  await page.getByRole('button', { name: /^Dentist\s*,\s*09:00/ }).click();
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start time')).toHaveValue('09:00');
  // one change (a fill is one value): one burst, whatever the pace of the run
  await panel.getByLabel('Start time').fill('14:00');
  await expect(page.getByText(/^Moved to Wed\s16\sJan\s2030,\s14:00/)).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0]?.body).toMatchObject({
    startLocal: '2030-01-16T14:00',
    endLocal: '2030-01-16T15:00',
  });
  await expect(page.getByText(/^Moved to /)).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Dentist\s*,\s*14:00/ })).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect.poll(() => api.writes.length).toBe(2);
  expect(api.writes[1]?.body).toMatchObject({
    startLocal: '2030-01-16T09:00',
    endLocal: '2030-01-16T10:00',
  });
  await expect(page.getByRole('button', { name: /^Dentist\s*,\s*09:00/ })).toBeVisible();
});

test('recurring event: time edit never auto-opens scope dialog; moving focus opens it', async ({
  page,
}) => {
  await mockApi(page, {
    events: [
      {
        ...e2eEvent(1, 'Standup', '2030-01-16T09:00', '2030-01-16T10:00'),
        rrule: 'FREQ=DAILY',
      },
    ],
  });
  await page.goto(WEEK);
  await page
    .getByRole('button', { name: /^Standup\s*,\s*09:00/ })
    .first()
    .click();
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start time')).toHaveValue('09:00');
  await panel.getByLabel('Start time').fill('11:00');
  // fixed wait only to verify the scope dialog does NOT auto-open after a pause
  await page.waitForTimeout(3000);
  await expect(page.getByRole('dialog', { name: 'Change a repeating event' })).toHaveCount(0);
  // moving focus out of the time fields opens the scope dialog
  await panel.getByLabel('Location').focus();
  await expect(page.getByRole('dialog', { name: 'Change a repeating event' })).toBeVisible();
});

test('recurring event: clicking another event while a time edit is pending asks scope first', async ({
  page,
}) => {
  await mockApi(page, {
    events: [
      {
        ...e2eEvent(1, 'Standup', '2030-01-16T09:00', '2030-01-16T10:00'),
        rrule: 'FREQ=DAILY',
      },
      e2eEvent(2, 'Lunch', '2030-01-16T12:00', '2030-01-16T13:00'),
    ],
  });
  await page.goto(WEEK);
  await page
    .getByRole('button', { name: /^Standup\s*,\s*09:00/ })
    .first()
    .click();
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start time')).toHaveValue('09:00');
  await panel.getByLabel('Start time').fill('11:00');
  await page.getByRole('button', { name: /^Lunch\s*,\s*12:00/ }).click();
  await expect(page.getByRole('dialog', { name: 'Change a repeating event' })).toBeVisible();
});
