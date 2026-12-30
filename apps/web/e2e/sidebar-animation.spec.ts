import { expect, test, type Page } from '@playwright/test';
import { mockApi, mockOidc, signedIn } from './mock.ts';

// The wide sidebar's Collapse / Expand slides (2026-12-30): the box between the sidebar and the
// main area animates its width (220 ms) and the main area follows; it ends at the right widths.
// Reduced motion: no transition.
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page);
});

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const width = async (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => Math.round(el.getBoundingClientRect().width));

test('collapse and expand slide; the main area ends at the right width', async ({ page }) => {
  // the config reduces motion for every spec; this one needs the animation
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'false');
  const box = page.locator('[data-sidebar-box]');
  expect(await box.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0.22s');
  expect(await width(page, '#main')).toBe(1440 - 248);

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'true');
  await expect(box).toHaveAttribute('data-sidebar-phase', 'idle');
  await expect.poll(() => width(page, '[data-sidebar-box]')).toBe(64);
  await expect.poll(() => width(page, '#main')).toBe(1440 - 64);

  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'false');
  await expect(box).toHaveAttribute('data-sidebar-phase', 'idle');
  await expect.poll(() => width(page, '[data-sidebar-box]')).toBe(248);
  await expect.poll(() => width(page, '#main')).toBe(1440 - 248);
  await expect(page.getByRole('link', { name: 'Projects' })).toBeVisible();
});

test('reduced motion: no transition, the rail at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const box = page.locator('[data-sidebar-box]');
  expect(await box.evaluate((el) => getComputedStyle(el).transitionDuration)).toBe('0s');
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'true');
  expect(await width(page, '[data-sidebar-box]')).toBe(64);
  expect(await width(page, '#main')).toBe(1440 - 64);
});
