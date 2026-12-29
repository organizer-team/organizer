import { expect, test, type Page } from '@playwright/test';
import { API, FAMILY, e2eArea, e2eTask, mockApi, mockOidc, signedIn } from './mock.ts';

// The window never scrolls: only the main area (and the sidebar on its own) does, in every
// layout. A long page: an area with 20 linked inbox entries and 40 linked tasks.
const area = e2eArea(1, 'Home');
const tasks = Array.from({ length: 40 }, (_, i) => e2eTask(i + 1, `Long list task ${i + 1}`));
const entries = Array.from({ length: 20 }, (_, i) => ({
  linkId: `00000000-0000-4000-8000-${String(8500 + i).padStart(12, '0')}`,
  position: `a${i}`,
  type: 'inbox',
  id: `00000000-0000-4000-8000-${String(8600 + i).padStart(12, '0')}`,
  title: `Linked inbox entry ${i + 1}`,
  home: 'inbox',
}));

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page, { areas: [area], tasks });
  // registered after mockApi, so it answers first: the area's links with the inbox entries added
  await page.route(`${API}/api/areas/${area.id}/links`, async (route) => {
    const taskItems = tasks.map((t, i) => ({
      linkId: `00000000-0000-4000-8000-${String(9500 + i).padStart(12, '0')}`,
      position: `b${i}`,
      id: t.id,
      title: t.title,
      type: 'task',
      status: t.status,
      version: t.version,
    }));
    await route.fulfill({
      json: { projects: [], items: [...entries, ...taskItems], hiddenArchivedCount: 0 },
    });
  });
});

const scrollTop = (page: Page) => page.evaluate(() => document.scrollingElement?.scrollTop ?? -1);

async function scrollMainToBottom(page: Page) {
  const main = page.locator('main#main');
  await expect(page.getByText('Long list task 40')).toBeAttached();
  await main.hover();
  for (let i = 0; i < 10; i += 1) await page.mouse.wheel(0, 2000);
  await expect
    .poll(() =>
      main.evaluate((el) => Math.ceil(el.scrollTop + el.clientHeight) >= el.scrollHeight - 1),
    )
    .toBe(true);
  expect(await scrollTop(page)).toBe(0);
  await page.getByText('Long list task 40').scrollIntoViewIfNeeded();
  await expect(page.getByText('Long list task 40')).toBeInViewport();
  expect(await scrollTop(page)).toBe(0);
  // no empty band below: the main area reaches the viewport's bottom edge, the document no further
  const viewport = page.viewportSize()!;
  const box = (await main.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(viewport.height);
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight)).toBe(viewport.height);
}

const pages = [
  ['area page', `/s/${FAMILY}/areas/${area.id}`],
  ['Tasks', `/s/${FAMILY}/tasks`],
] as const;

for (const [label, width, height] of [
  ['wide', 1440, 900],
  ['medium (rail)', 960, 800],
] as const) {
  test.describe(`${label} (${width} × ${height})`, () => {
    test.use({ viewport: { width, height } });
    for (const [name, path] of pages)
      test(`${name}: only the main area scrolls; the sidebar stays in place`, async ({ page }) => {
        await page.goto(path);
        await scrollMainToBottom(page);
        const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
        await expect(sidebar).toBeInViewport();
        expect((await sidebar.boundingBox())!.y).toBe(0);
      });
  });
}

test.describe('narrow (390 × 844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  for (const [name, path] of pages)
    test(`${name}: only the main area scrolls; the hamburger stays in place`, async ({ page }) => {
      await page.goto(path);
      await scrollMainToBottom(page);
      await expect(page.getByRole('button', { name: 'Open navigation' })).toBeInViewport();
    });

  test('one edge: hamburger icon, title, Filters and a card on the drawer content inset', async ({
    page,
  }) => {
    await page.goto(`/s/${FAMILY}/tasks`);
    const hamburger = page.getByRole('button', { name: 'Open navigation' });
    const title = page.getByRole('heading', { level: 1 });
    const filters = page.getByRole('button', { name: /^Filters/ });
    const card = page
      .getByRole('link', { name: 'Long list task 1', exact: true })
      .locator('xpath=ancestor::ul[1]');
    await expect(card).toBeVisible();
    const left = async (l: ReturnType<Page['locator']>) => (await l.boundingBox())!.x;
    const hit = (await hamburger.boundingBox())!;
    const icon = await left(hamburger.locator('svg'));
    const titleX = await title.evaluate((el) => {
      // the text's own left edge (a block heading spans the content box)
      const r = document.createRange();
      r.selectNodeContents(el);
      return r.getBoundingClientRect().x;
    });
    const filtersX = await left(filters);
    const cardX = await left(card);
    const main = await page.locator('main#main').evaluate((el) => {
      const s = getComputedStyle(el);
      return {
        left: parseFloat(s.paddingLeft),
        right: parseFloat(s.paddingRight),
        top: parseFloat(s.paddingTop),
      };
    });

    // the hit area stays 44 × 44
    expect(hit.width).toBeGreaterThanOrEqual(44);
    expect(hit.height).toBeGreaterThanOrEqual(44);

    // the drawer's content inset: its container's padding-left, in the open drawer
    await hamburger.click();
    const inset = await page
      .getByRole('navigation', { name: 'Sidebar' })
      .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
    expect(inset).toBeGreaterThan(0);

    for (const x of [icon, titleX, filtersX, cardX])
      expect(Math.abs(x - inset)).toBeLessThanOrEqual(1);
    expect(main.left).toBe(inset);
    expect(main.right).toBe(inset);
    expect(main.top).toBe(inset);
  });
});

test.describe('area strip and Areas cards (1440 × 900)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('a hidden Inbox strip stays hidden after a reload', async ({ page }) => {
    await page.goto(`/s/${FAMILY}/areas/${area.id}`);
    const strip = page.getByRole('region', { name: 'Inbox entries' });
    // 20 entries: collapsed by default; Show, then Hide, then reload
    await strip.getByRole('button', { name: 'Show' }).click();
    await expect(strip.getByRole('listitem')).toHaveCount(5);
    await expect(strip.getByRole('link', { name: 'Show all 20 in Inbox' })).toBeVisible();
    await strip.getByRole('button', { name: 'Hide' }).click();
    await expect(strip.getByRole('listitem')).toHaveCount(0);
    await page.reload();
    await expect(strip.getByRole('button', { name: 'Show' })).toBeVisible();
    await expect(strip.getByRole('listitem')).toHaveCount(0);
  });

  test('the title has the same font size and x in Areas Compact and Detailed', async ({ page }) => {
    await page.goto(`/s/${FAMILY}/areas`);
    const title = page.getByRole('link', { name: 'Home', exact: true });
    const measure = () =>
      title.evaluate((el) => ({
        x: Math.round(el.getBoundingClientRect().x),
        size: getComputedStyle(el).fontSize,
        weight: getComputedStyle(el).fontWeight,
      }));
    await page.getByRole('button', { name: 'Detailed' }).click();
    await expect(page.getByRole('article')).toHaveCount(1);
    const detailed = await measure();
    await page.getByRole('button', { name: 'Compact' }).click();
    await expect(page.getByRole('article')).toHaveCount(0);
    expect(await measure()).toEqual(detailed);
  });
});
