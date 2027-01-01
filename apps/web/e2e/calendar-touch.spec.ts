import { devices, expect, test, type CDPSession, type Page } from '@playwright/test';
import { e2eEvent, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// The Calendar on a phone (touch model, 2026-12-29): a swipe scrolls the time grid, a tap opens an
// event, a long-press lifts an event (drag moves it) or starts a draft on empty time, a plain tap on
// empty time creates nothing. Touches go through CDP (Input.dispatchTouchEvent), so the browser
// scrolls natively as on a device.
test.use({ ...devices['Pixel 7'], timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const today = () => new Date().toISOString().slice(0, 10);
const HOUR = 48;
const EVENT_ID = '00000000-0000-4000-8000-000000005001';

type Point = { x: number; y: number };
async function touch(cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', p?: Point) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' || !p ? [] : [{ x: p.x, y: p.y }],
  });
}
async function slide(cdp: CDPSession, from: Point, to: Point, steps = 8) {
  for (let i = 1; i <= steps; i++)
    await touch(cdp, 'touchMove', {
      x: from.x + ((to.x - from.x) * i) / steps,
      y: from.y + ((to.y - from.y) * i) / steps,
    });
}

async function openDay(page: Page) {
  const d = today();
  const api = await mockApi(page, {
    events: [e2eEvent(1, 'Dentist', `${d}T09:00`, `${d}T10:00`)],
  });
  await page.goto(`/s/${FAMILY}/calendar?view=day&date=${d}`);
  const block = page.getByRole('button', { name: /^Dentist\s*,\s*09:00/ });
  await expect(block).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  return { api, block, cdp, d };
}
async function center(page: Page, locator: ReturnType<Page['locator']>): Promise<Point> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not visible');
  return { x: box.x + box.width / 2, y: box.y + Math.min(box.height / 2, 12) };
}
/** A point of empty time in the day column (at `hour`), right of the event. */
async function slot(page: Page, d: string, hour: number): Promise<Point> {
  const dt = new Date(`${d}T00:00:00Z`);
  const w = dt.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const m = dt.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  const label = `${w}, ${dt.getUTCDate()} ${m}`;
  const box = await page.getByRole('group', { name: label }).boundingBox();
  if (!box) throw new Error('no column');
  return { x: box.x + box.width / 2, y: box.y + hour * HOUR + 4 };
}

test('a swipe scrolls the day grid', async ({ page }) => {
  const { block, cdp } = await openDay(page);
  const grid = page.locator('[data-calendar-grid] .overflow-y-auto');
  const before = await grid.evaluate((el) => el.scrollTop);
  const from = await center(page, block);
  await touch(cdp, 'touchStart', from);
  await slide(cdp, from, { x: from.x, y: from.y - 200 });
  await touch(cdp, 'touchEnd');
  await expect.poll(() => grid.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 50);
  await expect(page).not.toHaveURL(/\/events\//);
});

test('a tap on an event opens it', async ({ page }) => {
  const { block } = await openDay(page);
  const p = await center(page, block);
  await page.touchscreen.tap(p.x, p.y);
  await expect(page).toHaveURL(new RegExp(`/events/${EVENT_ID}`));
});

test('a long-press drag moves an event', async ({ page }) => {
  const { api, block, cdp, d } = await openDay(page);
  const from = await center(page, block);
  await touch(cdp, 'touchStart', from);
  // the hold is the gesture: the lift shows when the long-press fired
  await expect(block).toHaveClass(/ring-2/);
  await slide(cdp, from, { x: from.x, y: from.y + HOUR });
  await touch(cdp, 'touchEnd');
  await expect
    .poll(() => api.writes.at(-1)?.body)
    .toMatchObject({
      startLocal: `${d}T10:00`,
      endLocal: `${d}T11:00`,
    });
  await expect(page).not.toHaveURL(/\/events\//);
});

test('a long-press on empty time creates an event there', async ({ page }) => {
  const { cdp, d } = await openDay(page);
  const p = await slot(page, d, 14);
  await touch(cdp, 'touchStart', p);
  await expect(page.getByTestId('create-draft')).toBeVisible();
  await touch(cdp, 'touchEnd');
  const panel = page.getByRole('dialog', { name: 'Event details' });
  await expect(panel.getByLabel('Start time')).toHaveValue('14:00');
  await expect(panel.getByLabel('End time')).toHaveValue('15:00');
});

test('a plain tap on empty time creates nothing', async ({ page }) => {
  const { api, d } = await openDay(page);
  const p = await slot(page, d, 14);
  await page.touchscreen.tap(p.x, p.y);
  // a fixed wait only to check that nothing happens
  await page.waitForTimeout(800);
  await expect(page.getByTestId('create-draft')).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/events\//);
  expect(api.writes).toEqual([]);
});
