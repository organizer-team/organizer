import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { e2eAllDayEvent, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// The Calendar grid on touch screens (2026-12-30). A phone (390 × 844): the event panel is the
// bottom sheet and the draft frame stays visible above its top edge. Month exists from 768 px
// only (a phone shows Day and List), so its long-press move runs on a tablet-sized touch screen.
// Touches go through CDP (Input.dispatchTouchEvent), as in calendar-touch.spec.ts.

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const HOUR = 48;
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
const label = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  const w = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const m = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${w}, ${d.getUTCDate()} ${m}`;
};
async function box(page: Page, l: ReturnType<Page['locator']>) {
  const b = await l.boundingBox();
  if (!b) throw new Error('not visible');
  return b;
}

test.describe('phone', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
    timezoneId: 'UTC',
  });

  test('a long-press draft opens the sheet; the frame stays visible above its top edge', async ({
    page,
  }) => {
    await mockApi(page);
    await page.goto(`/s/${FAMILY}/calendar?view=day&date=2030-01-16`);
    const col = page.getByRole('group', { name: label('2030-01-16') });
    await expect(col).toBeVisible();
    const grid = page.locator('[data-calendar-grid] .overflow-y-auto');
    // 16:00: low in the grid, where the sheet will come up
    await grid.evaluate((el) => (el.scrollTop = 10 * 48));
    const c = await box(page, col);
    const cdp = await page.context().newCDPSession(page);
    const p = { x: c.x + c.width / 2, y: c.y + 16 * HOUR + 4 };
    await touch(cdp, 'touchStart', p);
    await expect(page.getByTestId('create-draft')).toBeVisible();
    await touch(cdp, 'touchEnd');
    const sheet = page.getByRole('dialog', { name: 'Event details' });
    await expect(sheet.getByLabel('Start time')).toHaveValue('16:00');
    await expect(sheet).not.toHaveAttribute('data-docked-panel', '');
    const frame = page.getByTestId('create-draft');
    await expect(frame).toBeVisible();
    await expect
      .poll(async () => {
        const f = await frame.boundingBox();
        const s = await sheet.boundingBox();
        return f && s ? s.y - (f.y + f.height) : -1;
      })
      .toBeGreaterThanOrEqual(0);
  });
});

test.describe('tablet', () => {
  test.use({
    viewport: { width: 1024, height: 768 },
    hasTouch: true,
    isMobile: true,
    timezoneId: 'UTC',
  });

  test('Month: a long-press drag moves a bar; a tap opens it', async ({ page }) => {
    const api = await mockApi(page, {
      events: [e2eAllDayEvent(1, 'Trip', '2030-01-16', '2030-01-16')],
    });
    // the page's clock: the long-press and the swallow window run on it, never on real time
    await page.clock.install();
    await page.goto(`/s/${FAMILY}/calendar?view=month&date=2030-01-16`);
    const bar = page.getByRole('button', { name: /^Trip\s*,\s*all day/ });
    await expect(bar).toBeVisible();
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    const b = await box(page, bar);
    const target = await box(page, page.getByRole('group', { name: label('2030-01-18') }));
    const cdp = await page.context().newCDPSession(page);
    const from = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    await touch(cdp, 'touchStart', from);
    await page.clock.runFor(450);
    await expect(bar).toHaveClass(/ring-2/);
    await slide(cdp, from, { x: target.x + target.width / 2, y: from.y });
    await touch(cdp, 'touchEnd');
    await expect
      .poll(() => api.writes.at(-1)?.body)
      .toMatchObject({
        startDate: '2030-01-18',
        endDate: '2030-01-18',
      });
    await expect(page).not.toHaveURL(/\/events\//);
    const moved = await box(page, page.getByRole('button', { name: /^Trip\s*,\s*all day/ }));
    const centre = { x: moved.x + moved.width / 2, y: moved.y + moved.height / 2 };
    // a tap inside the 700 ms after the drag is swallowed (a fixed wait only to prove nothing opens)
    await page.touchscreen.tap(centre.x, centre.y);
    await page.waitForTimeout(300);
    await expect(page).not.toHaveURL(/\/events\//);
    // after it, one tap opens the event
    await page.clock.fastForward(800);
    await page.touchscreen.tap(centre.x, centre.y);
    await expect(page).toHaveURL(/\/events\//);
  });
});
