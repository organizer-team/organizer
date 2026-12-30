import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAMILY, e2eInbox, e2eTask, mockApi, mockOidc, signedIn } from './mock.ts';

// Stacked sheets (2026-12-30): a sheet opened from inside another one covers it (its top edge at or
// above the lower one's); closing it reveals the lower sheet with its scroll.

const S = `/s/${FAMILY}`;
const NOW = '2026-12-22T10:00:00.000Z';
const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of the notes`).join('\n');
const task = { ...e2eTask(1, 'Shortlist three flats'), description: long };
const [inboxTask] = e2eInbox();

test.use({ locale: 'en-US', timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page, {
    familyRole: 'owner',
    now: NOW,
    tasks: [
      task,
      {
        ...e2eTask(2, inboxTask!.title as string),
        id: inboxTask!.id,
        home: 'inbox',
        description: long,
      },
    ],
    inbox: [{ ...inboxTask, description: long }],
  });
});

const top = (l: Locator) => l.evaluate((el) => Math.round(el.getBoundingClientRect().top));
const bodyScroll = (sheet: Locator) =>
  sheet.locator('[data-sheet-body]').evaluate((el) => Math.round(el.scrollTop));

async function scrollPanel(sheet: Locator) {
  await sheet.locator('[data-sheet-body]').evaluate((el) => {
    el.scrollTop = 120;
  });
  await expect.poll(() => bodyScroll(sheet)).toBeGreaterThan(0);
  return bodyScroll(sheet);
}

/** Opens the ⋯ sheet of `panel`, checks the cover rule, closes it, checks the panel is back. */
async function coverAndReveal(page: Page, panel: Locator, title: string) {
  const scroll = await scrollPanel(panel);
  const panelTop = await top(panel);
  const more = panel.getByRole('button', { name: `Actions for ${title}` });
  // ⋯ sits at the top of the scrolling body: a click that does not scroll it into view first
  // (Playwright's would), as a tap on it while it is still on screen
  await more.evaluate((el) => (el as HTMLElement).click());
  const actions = page.locator('[data-menu-sheet]');
  await expect(actions).toBeVisible();
  await expect.poll(() => top(actions)).toBeLessThanOrEqual(panelTop);
  // the lower handle is hidden while covered
  await expect(panel.locator('[data-swipe-handle]')).toHaveClass(/invisible/);
  await page.keyboard.press('Escape');
  await expect(actions).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(panel.locator('[data-swipe-handle]')).not.toHaveClass(/invisible/);
  expect(await bodyScroll(panel)).toBe(scroll);
  await expect(more).toBeFocused();
}

test.describe('390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('task panel: the actions sheet covers it, closing reveals it with its scroll', async ({
    page,
  }) => {
    await page.goto(`${S}/tasks/${task.id}`);
    const panel = page.getByRole('dialog', { name: 'Task details' });
    await expect(panel.getByRole('combobox', { name: 'Status' })).toBeVisible();
    await coverAndReveal(page, panel, task.title);
  });

  test('Inbox panel: the same', async ({ page }) => {
    await page.goto(`${S}/inbox/items/${inboxTask!.id as string}`);
    const panel = page.locator('[data-sheet]').first();
    await expect(panel.getByRole('button', { name: /^Actions for/ })).toBeVisible();
    await coverAndReveal(page, panel, inboxTask!.title as string);
  });
});

test.describe('1440 px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a centred sheet opened from the task panel covers it', async ({ page }) => {
    await page.goto(`${S}/tasks/${task.id}`);
    const panel = page.getByRole('dialog', { name: 'Task details' });
    await expect(panel.getByRole('combobox', { name: 'Status' })).toBeVisible();
    const scroll = await scrollPanel(panel);
    const panelTop = await top(panel);
    const more = panel.getByRole('button', { name: `Actions for ${task.title}` });
    await more.evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
    // a flyout at this width (Radix opens it on Enter too)
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: /Create project/ }).click();
    const upper = page.locator('[data-sheet-content]:not([data-sheet])');
    await expect(upper).toBeVisible();
    await expect.poll(() => top(upper)).toBeLessThanOrEqual(panelTop);
    await page.keyboard.press('Escape');
    await expect(upper).toHaveCount(0);
    await expect(panel).toBeVisible();
    expect(await bodyScroll(panel)).toBe(scroll);
    // a trigger-less sheet opened from a flyout entry: focus back on the ⋯ button
    await expect(more).toBeFocused();
  });
});
