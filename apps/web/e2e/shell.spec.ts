import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { mockApi, mockOidc, signedIn } from './mock.ts';

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });

// Signed in through the mocked OIDC provider; the API is mocked too (e2e/mock.ts).
test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page);
});

test.describe('wide (1440 px)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('/ redirects to the Inbox', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/s\/[0-9a-f-]+\/inbox$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  });

  test('collapses by the button and the shortcut, remembered after a reload', async ({ page }) => {
    await page.goto('/');
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'false');
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'true');
    expect((await sidebar(page).boundingBox())?.width).toBe(64);
    await page.reload();
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'true');
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'false');
  });

  test('focus stays put when the rail toggles', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Collapse sidebar' }).focus();
    await page.keyboard.press('Enter');
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'true');
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeFocused();

    const projects = page.getByRole('link', { name: 'Projects' });
    await projects.focus();
    await page.keyboard.press('ControlOrMeta+Backslash');
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'false');
    await expect(projects).toBeFocused();
  });

  test('theme and style switches change the html attributes', async ({ page }) => {
    await page.goto('/settings');
    const html = page.locator('html');
    await page.getByLabel('Dark').check();
    await expect(html).toHaveAttribute('data-theme', 'dark');
    await page.getByLabel('Vivid').check();
    await expect(html).toHaveAttribute('data-style', 'vivid');
    await page.getByLabel('Light').check();
    await expect(html).toHaveAttribute('data-theme', 'light');
    await expect(html).toHaveAttribute('data-style', 'vivid');
    await page.reload();
    await expect(html).toHaveAttribute('data-style', 'vivid');
  });

  test('unknown routes show Page not found', async ({ page }) => {
    await page.goto('/no/such/page');
    await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
    await page.getByRole('link', { name: 'Go to my spaces' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  });

  for (const theme of ['light', 'dark'] as const) {
    for (const style of ['calm', 'vivid'] as const) {
      test(`axe: no serious or critical violations (${style} ${theme})`, async ({ page }) => {
        await page.unrouteAll();
        await signedIn(page);
        await mockOidc(page);
        await mockApi(page, { theme, style });
        await page.addInitScript(
          ({ t, s }) => {
            localStorage.setItem('organizer.theme', t);
            localStorage.setItem('organizer.style', s);
          },
          { t: theme, s: style },
        );
        for (const path of ['/', '/settings', '/signin?again=1']) {
          await page.goto(path);
          await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
          await expect(page.locator('html')).toHaveAttribute('data-style', style);
          const results = await new AxeBuilder({ page }).analyze();
          const serious = results.violations.filter(
            (v) => v.impact === 'serious' || v.impact === 'critical',
          );
          expect(serious, JSON.stringify(serious, null, 2)).toEqual([]);
        }
      });
    }
  }
});

test.describe('medium (960 px)', () => {
  test.use({ viewport: { width: 960, height: 800 } });

  test('shows the icon rail', async ({ page }) => {
    await page.goto('/');
    await expect(sidebar(page)).toHaveAttribute('data-collapsed', 'true');
    await expect(page.getByRole('link', { name: 'Inbox' })).toBeVisible();
    await page.getByRole('link', { name: 'Projects' }).focus();
    await expect(page.getByRole('tooltip', { name: 'Projects' })).toBeVisible();
  });
});

test.describe('narrow (720 px)', () => {
  test.use({ viewport: { width: 720, height: 900 } });

  test('opens the drawer, traps focus, closes with Escape and the backdrop', async ({ page }) => {
    await page.goto('/');
    await expect(sidebar(page)).toHaveCount(0);
    const menu = page.getByRole('button', { name: 'Open navigation' });
    expect((await menu.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    await menu.click();
    const dialog = page.getByRole('dialog', { name: 'Navigation' });
    await expect(dialog).toBeVisible();

    for (let i = 0; i < 25; i++) {
      await page.keyboard.press('Tab');
      expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(menu).toBeFocused();

    // Backdrop: wait until the drawer is open and settled, then click the overlay itself (to the right of
    // the drawer, which covers its left part). Radix starts listening for outside pointer events one tick
    // after opening, so a click by coordinates right after opening could land too early.
    await menu.click();
    await expect(dialog).toBeVisible();
    const backdrop = page.getByTestId('drawer-backdrop');
    await expect(backdrop).toBeVisible();
    const drawerBox = await dialog.boundingBox();
    const backdropBox = await backdrop.boundingBox();
    if (!drawerBox || !backdropBox) throw new Error('drawer or backdrop has no box');
    expect(drawerBox.width).toBeLessThan(backdropBox.width - 40);
    await backdrop.click({
      position: {
        x: (drawerBox.x + drawerBox.width + backdropBox.width) / 2,
        y: backdropBox.height / 2,
      },
    });
    await expect(dialog).toHaveCount(0);
    await expect(menu).toBeFocused();

    await menu.click();
    await page.getByRole('link', { name: 'Tasks' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Tasks' })).toBeVisible();
  });
});
