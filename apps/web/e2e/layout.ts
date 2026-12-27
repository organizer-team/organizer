import { expect, type Page } from '@playwright/test';

/**
 * The right edge of the page header's last action (the header itself when it has none) equals the
 * right edge of the page container (`data-testid="page-container"`) within 1 px.
 */
export async function expectHeaderAligned(page: Page) {
  const container = page.getByTestId('page-container').first();
  const header = container.locator(
    '[data-testid="page-header-actions"], [data-testid="page-header"]',
  );
  const target =
    (await header.count()) > 0
      ? header.first().locator(':scope > *').last()
      : container.locator('header').first();
  await expect(target).toBeVisible();
  const box = await container.boundingBox();
  const last = await target.boundingBox();
  expect(box).not.toBeNull();
  expect(last).not.toBeNull();
  expect(Math.abs(box!.x + box!.width - (last!.x + last!.width))).toBeLessThanOrEqual(1);
}
