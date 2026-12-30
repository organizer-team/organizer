import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAMILY, PERSONAL, e2eTask, mockApi, mockOidc, signedIn } from './mock.ts';

// Overlays (2026-12-29): the drawer (85 % in portrait, at most 320 px in landscape, swipe to
// close), every modal window as one bottom sheet (full width below 600 px, centred at most 640 px
// from 600 px) with a grab handle, and one dark scrim in every theme. The config runs with reduced
// motion (a plain fade); one test turns it off to see the slide.

const task = e2eTask(1, 'Pack the books');

async function setup(page: Page, theme = 'light') {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page, { tasks: [task], theme });
}

const box = async (l: Locator) => (await l.boundingBox())!;

/** Drags `from` (its centre) by dx, dy with the mouse (pointer events), in steps. */
async function dragBy(page: Page, from: Locator, dx: number, dy: number) {
  const b = await box(from);
  const x = b.x + b.width / 2;
  const y = b.y + b.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
}

async function openPalette(page: Page) {
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(
    page.getByRole('button', { name: /^(Search|Open navigation)/ }).first(),
  ).toBeVisible();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Search' });
  await expect(palette).toBeVisible();
  return palette;
}

async function openTaskPanel(page: Page) {
  await page.goto(`/s/${FAMILY}/tasks/${task.id}`);
  const panel = page.getByRole('dialog', { name: 'Task details' });
  await expect(panel).toBeVisible();
  return panel;
}

/** The sheet sits at the bottom with its handle at the top centre. */
async function expectSheet(page: Page, sheet: Locator) {
  const vp = page.viewportSize()!;
  // the slide (or fade) has ended: the box no longer moves
  await expect
    .poll(async () => Math.round((await box(sheet)).y + (await box(sheet)).height))
    .toBe(vp.height);
  const handle = sheet.locator('[data-sheet-handle]');
  await expect(handle).toHaveAccessibleName('Close');
  const s = await box(sheet);
  const h = await box(handle);
  expect(h.height).toBeGreaterThanOrEqual(44);
  expect(Math.abs(h.y - s.y)).toBeLessThanOrEqual(2);
  expect(Math.abs(h.x + h.width / 2 - (s.x + s.width / 2))).toBeLessThanOrEqual(1);
  return s;
}

test.describe('phone (390 × 844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test.beforeEach(({ page }) => setup(page));

  test('the drawer is at most 85 % wide; it opens and closes (scrim, Esc, a swipe)', async ({
    page,
  }) => {
    await page.goto(`/s/${FAMILY}/tasks`);
    const menu = page.getByRole('button', { name: 'Open navigation' });
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    await menu.click();
    await expect(drawer).toBeVisible();
    const b = await box(drawer);
    expect(b.width).toBeLessThanOrEqual(390 * 0.85 + 1);
    expect(b.x).toBe(0);
    // scrim tap (right of the drawer)
    await page.mouse.click(380, 400);
    await expect(drawer).toBeHidden();
    await menu.click();
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    // a short swipe snaps back, a long one closes it
    await menu.click();
    await expect(drawer).toBeVisible();
    const user = drawer.getByRole('navigation', { name: 'Sidebar' });
    await dragBy(page, user, -40, 0);
    await expect(drawer).toBeVisible();
    await expect.poll(async () => (await box(drawer)).x).toBe(0);
    await dragBy(page, user, -150, 0);
    await expect(drawer).toBeHidden();
  });

  test('the search palette is a full-width bottom sheet; dragging its handle closes it', async ({
    page,
  }) => {
    await page.goto(`/s/${FAMILY}/tasks`);
    const palette = await openPalette(page);
    const s = await expectSheet(page, palette);
    expect(s.x).toBe(0);
    expect(Math.round(s.width)).toBe(390);
    // a strip of the page stays visible above it
    expect(s.y).toBeGreaterThan(0);
    await dragBy(page, palette.locator('[data-sheet-handle]'), 0, 400);
    await expect(palette).toBeHidden();
  });

  test('a task panel is a full-width bottom sheet; a short drag snaps back, a long one closes', async ({
    page,
  }) => {
    const panel = await openTaskPanel(page);
    const s = await expectSheet(page, panel);
    expect(s.x).toBe(0);
    expect(Math.round(s.width)).toBe(390);
    const handle = panel.locator('[data-sheet-handle]');
    await dragBy(page, handle, 0, 60);
    await expect(panel).toBeVisible();
    await expect.poll(async () => Math.round((await box(panel)).y)).toBe(Math.round(s.y));
    await dragBy(page, handle, 0, 500);
    await expect(panel).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/tasks$`));
  });
});

test.describe('desktop (1440 × 900)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test.beforeEach(({ page }) => setup(page));

  for (const [name, openSheet] of [
    ['search palette', openPalette],
    ['task panel', openTaskPanel],
  ] as const)
    test(`the ${name} is a bottom sheet centred at most 640 px wide`, async ({ page }) => {
      await page.goto(`/s/${FAMILY}/tasks`);
      const sheet = await openSheet(page);
      const s = await expectSheet(page, sheet);
      expect(s.width).toBeLessThanOrEqual(641);
      expect(Math.abs(s.x - (1440 - s.width) / 2)).toBeLessThanOrEqual(1);
      // as tall as its content, at most 100dvh - 1.5rem: at least that gap at the top
      expect(s.y).toBeGreaterThanOrEqual(24 - 1);
      await dragBy(page, sheet.locator('[data-sheet-handle]'), 0, 600);
      await expect(sheet).toBeHidden();
    });
});

test.describe('landscape', () => {
  test.beforeEach(({ page }) => setup(page));

  // 844 × 390 is at the rail breakpoint (≥ 768 px): the rail, no drawer at all
  test('844 × 390: the rail, no 85 % drawer', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(`/s/${FAMILY}/tasks`);
    const nav = page.getByRole('navigation', { name: 'Sidebar' });
    await expect(nav).toHaveAttribute('data-collapsed', 'true');
    expect((await box(nav)).width).toBeLessThanOrEqual(320);
    await expect(page.getByRole('button', { name: 'Open navigation' })).toHaveCount(0);
  });

  // a smaller phone in landscape still has the drawer: its usual width, at most 320 px
  test('740 × 360: the drawer keeps its usual width, not 85 %', async ({ page }) => {
    await page.setViewportSize({ width: 740, height: 360 });
    await page.goto(`/s/${FAMILY}/tasks`);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const b = await box(page.getByRole('dialog', { name: 'Navigation' }));
    expect(b.width).toBeLessThanOrEqual(320);
    expect(b.width).toBeLessThan(740 * 0.85 - 1);
  });
});

test.describe('motion (no reduced motion)', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    contextOptions: { reducedMotion: 'no-preference' },
  });
  test.beforeEach(({ page }) => setup(page));

  test('the drawer slides in from the left; sheets slide up', async ({ page }) => {
    await page.goto(`/s/${FAMILY}/tasks`);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const drawer = page.getByRole('dialog', { name: 'Navigation' });
    expect(await drawer.evaluate((el) => getComputedStyle(el).animationName)).toBe('drawer-in');
    await page.keyboard.press('Escape');
    await expect(drawer).toBeHidden();
    const palette = await openPalette(page);
    expect(await palette.evaluate((el) => getComputedStyle(el).animationName)).toBe('sheet-in');
  });

  test('reduced motion: a plain fade instead', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/s/${FAMILY}/tasks`);
    const palette = await openPalette(page);
    expect(await palette.evaluate((el) => getComputedStyle(el).animationName)).toBe(
      'overlay-fade-in',
    );
  });
});

for (const theme of ['light', 'dark'])
  test(`the scrim is dark in the ${theme} theme`, async ({ page }) => {
    await setup(page, theme);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/s/${FAMILY}/tasks`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const open of [
      async () => {
        await page.getByRole('button', { name: 'Open navigation' }).click();
        return page.getByTestId('drawer-backdrop');
      },
      async () => {
        await openPalette(page);
        return page.getByTestId('sheet-scrim');
      },
    ]) {
      const scrim = await open();
      const bg = await scrim.evaluate((el) => getComputedStyle(el).backgroundColor);
      const [r, g, b, a = 1] = bg.match(/[\d.]+/g)!.map(Number);
      expect(Math.max(r!, g!, b!)).toBeLessThanOrEqual(30);
      expect(a).toBeGreaterThanOrEqual(0.5);
      expect(a).toBeLessThanOrEqual(0.6);
      await page.keyboard.press('Escape');
      await expect(scrim).toBeHidden();
    }
  });

// Sheet height (2026-12-29): as tall as the content, up to the near-full-height maximum, then the
// body scrolls.
for (const [width, height, gap] of [
  [390, 844, 48],
  [1440, 900, 24],
] as const)
  test(`${width} px: a confirm sheet is only as tall as its content; long content is capped and scrolls`, async ({
    page,
  }) => {
    await signedIn(page);
    await mockOidc(page);
    await mockApi(page, {
      trash: [
        {
          type: 'task',
          id: '00000000-0000-4000-8000-000000008003',
          title: 'Call the plumber',
          deletedAt: '2026-12-20T10:00:00.000Z',
          deletedBy: null,
          purgeAt: '2027-01-19T10:00:00.000Z',
        },
      ],
    });
    await page.setViewportSize({ width, height });
    // the personal space: its owner may empty the trash
    await page.goto(`/s/${PERSONAL}/trash`);
    await page.getByRole('button', { name: 'Empty trash' }).click();
    const sheet = page.getByRole('dialog');
    await expect(sheet).toBeVisible();
    await expect
      .poll(async () => Math.round((await box(sheet)).y + (await box(sheet)).height))
      .toBe(height);
    const short = await box(sheet);
    // short: well under the maximum
    expect(short.height).toBeLessThan(height / 2);
    // long content: capped at the maximum, the body scrolls
    const body = await sheet.evaluate((el) => {
      const scroller = el.querySelector<HTMLElement>('[data-sheet-body]')!;
      const tall = document.createElement('div');
      tall.style.height = '3000px';
      // like real content, it does not shrink below its own height (the body is a flex column)
      tall.style.flexShrink = '0';
      scroller.appendChild(tall);
      return {
        height: el.getBoundingClientRect().height,
        scrolls: scroller.scrollHeight > scroller.clientHeight,
      };
    });
    expect(Math.round(body.height)).toBe(height - gap);
    expect(body.scrolls).toBe(true);
  });
