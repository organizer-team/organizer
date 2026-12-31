import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAMILY, e2eInbox, e2eTask, mockApi, mockOidc, signedIn } from './mock.ts';

// Item rows choose one or two lines by their list's own width (2026-12-29, a container query):
// a one-line row keeps at least 16 rem for its title; its link chips come after the title, only
// whole chips, then "+N" in its own box (never clipped). Otherwise the row is two lines.

const links = [1, 2, 3, 4].map((n) => ({
  id: `00000000-0000-4000-8000-00000000090${n}`,
  title: `A rather long project name ${n}`,
  kind: 'project',
}));

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  const inbox = e2eInbox().map((item, i) => (i === 0 ? { ...item, links } : item));
  const tasks = [
    { ...e2eTask(1, 'Plan the move'), dueDate: '2030-01-05', links },
    e2eTask(2, 'Short one'),
  ];
  await mockApi(page, { inbox, tasks });
});

/**
 * The chips of a one-line row: every shown chip ends inside the clipping box, "+N" lies wholly
 * inside the cell and the row, and some chips are collapsed when "+N" shows.
 */
async function expectWholeChips(row: Locator) {
  const cell = row.locator('[data-part="chips"]');
  const r = await cell.evaluate((el) => {
    const box = el.firstElementChild!.getBoundingClientRect();
    const cellBox = el.getBoundingClientRect();
    const li = el.closest('li')!.getBoundingClientRect();
    const shown = Array.from(el.querySelectorAll('[data-chip]:not([data-collapsed])')).map((c) =>
      c.getBoundingClientRect(),
    );
    const more = el.querySelector('[data-part="more-chips"]')?.getBoundingClientRect() ?? null;
    return {
      box: { left: box.left, right: box.right },
      cell: { left: cellBox.left, right: cellBox.right },
      row: { left: li.left, right: li.right },
      shown: shown.map((c) => ({ left: c.left, right: c.right })),
      more: more && { left: more.left, right: more.right, width: more.width },
      collapsed: el.querySelectorAll('[data-collapsed]').length,
    };
  });
  for (const c of r.shown) expect(c.right).toBeLessThanOrEqual(r.box.right + 0.5);
  expect(r.more).not.toBeNull();
  expect(r.more!.width).toBeGreaterThan(0);
  expect(r.more!.left).toBeGreaterThanOrEqual(r.cell.left - 0.5);
  expect(r.more!.right).toBeLessThanOrEqual(r.cell.right + 0.5);
  expect(r.more!.right).toBeLessThanOrEqual(r.row.right + 0.5);
  expect(r.collapsed).toBeGreaterThan(0);
  await expect(row.locator('[data-part="more-chips"]')).toHaveText(`+${r.collapsed}`);
  // the collapsed chips are still read out
  await expect(row.getByRole('list', { name: /^Links of/ }).getByRole('listitem')).toHaveCount(4);
}

async function inboxRows(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto(`/s/${FAMILY}/inbox`);
  const rows = page.locator('li[data-row]');
  await expect(rows.first()).toBeVisible();
  return rows;
}

for (const [width, expected] of [
  [590, 'two'],
  [700, 'one'],
  [1024, 'one'],
] as const)
  test(`Inbox at ${width} px: a one-line row's title is at least 16 rem wide`, async ({ page }) => {
    const rows = await inboxRows(page, width);
    const layouts = await rows.evaluateAll((lis) =>
      lis.map((li) => {
        const main = li.querySelector('[data-part="main"]')!.getBoundingClientRect();
        const line2 = li.querySelector('[data-line="2"]')?.getBoundingClientRect();
        return {
          // two lines: Type and Ready start below the title column
          twoLine: line2 ? line2.top >= main.bottom - 1 : null,
          title: main.width,
          // nothing overflows the row: the last cell ends inside its padding
          overflow:
            li.lastElementChild!.getBoundingClientRect().right -
            (li.getBoundingClientRect().right - parseFloat(getComputedStyle(li).paddingRight)),
          rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
        };
      }),
    );
    expect(layouts.length).toBeGreaterThan(0);
    for (const l of layouts) {
      if (l.twoLine === false) expect(l.title).toBeGreaterThanOrEqual(16 * l.rem - 0.5);
      expect(l.overflow).toBeLessThanOrEqual(0.5);
      expect(l.twoLine).toBe(expected === 'two');
    }
    const first = rows.first();
    const chips = first.locator('[data-part="chips"]');
    const mainBox = (await first.locator('[data-part="main"]').boundingBox())!;
    const chipsBox = (await chips.boundingBox())!;
    if (expected === 'one') {
      // after the title, whole chips only, then "+N"
      expect(chipsBox.x).toBeGreaterThanOrEqual(mainBox.x + mainBox.width - 1);
      await expectWholeChips(first);
    } else {
      // under the title, all of them, no "+N"
      expect(chipsBox.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height - 1);
      await expect(chips.locator('[data-part="more-chips"]')).toHaveCount(0);
      await expect(chips.locator('[data-chip]:not([data-collapsed])')).toHaveCount(4);
    }
  });

test('Tasks at 1024 px: one-line chips are whole, then "+N" before the due date', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(`/s/${FAMILY}/tasks`);
  const row = page.getByRole('link', { name: 'Plan the move' }).locator('xpath=ancestor::li[1]');
  await expect(row).toBeVisible();
  const cell = row.locator('[data-part="chips"]');
  const r = await cell.evaluate((el) => {
    const box = el.firstElementChild!.getBoundingClientRect();
    const cellBox = el.getBoundingClientRect();
    const shown = Array.from(el.querySelectorAll('[data-chip]:not([data-collapsed])')).map(
      (c) => c.getBoundingClientRect().right,
    );
    const more = el.querySelector('[data-part="more-chips"]')?.getBoundingClientRect();
    return { right: box.right, cellRight: cellBox.right, shown, more: more && more.right };
  });
  for (const right of r.shown) expect(right).toBeLessThanOrEqual(r.right + 0.5);
  expect(r.more).toBeTruthy();
  expect(r.more!).toBeLessThanOrEqual(r.cellRight + 0.5);
  // the collapsed links stay reachable (sr-only, shown while focused)
  await expect(row.getByRole('link', { name: 'A rather long project name 4' })).toHaveCount(1);
  const title = (await row.getByRole('link', { name: 'Plan the move' }).boundingBox())!;
  expect(title.width).toBeGreaterThan(0);
});

// Resizes after load (round 4): the chips box follows the list's width both ways.

type RowCheck = { shown: number; collapsed: number };

/**
 * The rules of every row after a resize: a one-line row keeps its title at least 16 rem wide,
 * nothing ends past the row's padding, shown chips end inside their clip box, "+N" is inside the
 * cell and the row and counts the collapsed chips. Returns the chips of the row with links.
 */
async function expectRowRules(page: Page, chipsRow: Locator): Promise<RowCheck> {
  await expect
    .poll(async () => {
      const layouts = await page
        .locator('li[data-row], li:has([data-part="main"])')
        .evaluateAll((lis) =>
          lis.map((li) => {
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
            const main = li.querySelector('[data-part="main"]')!.getBoundingClientRect();
            const chips = li.querySelector('[data-part="chips"]')?.getBoundingClientRect();
            const twoLine = chips ? chips.top >= main.bottom - 1 : false;
            const limit =
              li.getBoundingClientRect().right - parseFloat(getComputedStyle(li).paddingRight);
            let overflow = -Infinity;
            for (const el of Array.from(li.querySelectorAll('*'))) {
              if (el.closest('[data-collapsed]')) continue;
              const r = el.getBoundingClientRect();
              if (r.width === 0) continue;
              overflow = Math.max(overflow, r.right - limit);
            }
            return { ok: overflow <= 0.5 && (twoLine || main.width >= 16 * rem - 0.5) };
          }),
        );
      return layouts.length > 0 && layouts.every((l) => l.ok);
    })
    .toBe(true);
  const cell = chipsRow.locator('[data-part="chips"]');
  let settled: { shown: number; collapsed: number } = { shown: 0, collapsed: 0 };
  await expect
    .poll(async () => {
      const r = await cell.evaluate((el) => {
        if (el.getAttribute('data-fit') === 'measure') return null;
        const box = el.firstElementChild!.getBoundingClientRect();
        const cellBox = el.getBoundingClientRect();
        const li = el.closest('li')!.getBoundingClientRect();
        const shown = Array.from(el.querySelectorAll('[data-chip]:not([data-collapsed])')).map(
          (c) => c.getBoundingClientRect().right,
        );
        const moreEl = el.querySelector('[data-part="more-chips"]');
        const more = moreEl?.getBoundingClientRect() ?? null;
        return {
          boxRight: box.right,
          cell: { left: cellBox.left, right: cellBox.right },
          rowRight: li.right,
          shown,
          more: more && { left: more.left, right: more.right },
          moreText: moreEl?.textContent?.trim() ?? null,
          collapsed: el.querySelectorAll('[data-collapsed]').length,
        };
      });
      if (!r) return false;
      const shownOk = r.shown.every((right) => right <= r.boxRight + 0.5);
      const moreOk =
        r.collapsed > 0
          ? r.more !== null &&
            r.more.left >= r.cell.left - 0.5 &&
            r.more.right <= r.cell.right + 0.5 &&
            r.more.right <= r.rowRight + 0.5 &&
            r.moreText === `+${r.collapsed}`
          : r.more === null && r.moreText === null;
      if (!shownOk || !moreOk) return false;
      settled = { shown: r.shown.length, collapsed: r.collapsed };
      return true;
    })
    .toBe(true);
  return settled;
}

/** Waits until the layout settled at the new size (the fit ran again). */
async function resize(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

test('Inbox loaded at 1024 px, narrowed to 700 px', async ({ page }) => {
  const rows = await inboxRows(page, 1024);
  const row = rows.first();
  await expectRowRules(page, row);
  await resize(page, 700, 900);
  await expectRowRules(page, row);
});

test('Inbox loaded at 1440 px shrinks its chips at 1024 px and shows them again when widened', async ({
  page,
}) => {
  const rows = await inboxRows(page, 1440);
  const row = rows.first();
  const wide = await expectRowRules(page, row);
  expect(wide.shown).toBeGreaterThan(0);
  await resize(page, 1024, 900);
  await expect
    .poll(() => row.locator('[data-chip]:not([data-collapsed])').count())
    .toBeLessThan(wide.shown);
  await expectRowRules(page, row);
  await resize(page, 700, 900);
  await expectRowRules(page, row);
  // growing shows more chips again
  await resize(page, 1440, 900);
  await expect
    .poll(() => row.locator('[data-chip]:not([data-collapsed])').count())
    .toBe(wide.shown);
  await expectRowRules(page, row);
});

test('Tasks loaded at 1024 px, narrowed to 760 px', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(`/s/${FAMILY}/tasks`);
  const row = page.getByRole('link', { name: 'Plan the move' }).locator('xpath=ancestor::li[1]');
  await expect(row).toBeVisible();
  await expectRowRules(page, row);
  await resize(page, 760, 900);
  await expectRowRules(page, row);
});

test('Inbox: a rotation-like resize 1024 × 768 → 768 × 1024 and back', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  const rows = await inboxRows(page, 1024);
  const row = rows.first();
  const before = await expectRowRules(page, row);
  await resize(page, 768, 1024);
  await expectRowRules(page, row);
  await resize(page, 1024, 768);
  await expect.poll(async () => (await expectRowRules(page, row)).shown).toBe(before.shown);
});

test('Inbox: a renamed link chip is measured again', async ({ page }) => {
  const rows = await inboxRows(page, 1440);
  const row = rows.first();
  const before = await expectRowRules(page, row);
  expect(before.shown).toBeGreaterThan(0);
  // the first two projects get short names (chips are capped at 10 rem, so only a shorter name
  // changes a chip's width); the list is loaded again
  const long = links.map((l, i) => (i < 2 ? { ...l, title: `P${i + 1}` } : l));
  await page.route(/\/api\/spaces\/[^/]+\/inbox(\?|$)/, (route) =>
    route.fulfill({
      json: {
        items: e2eInbox().map((item, i) => (i === 0 ? { ...item, links: long } : item)),
        nextCursor: null,
      },
    }),
  );
  await page.goto(`/s/${FAMILY}/inbox`);
  await expect(row.getByText('P1', { exact: true })).toBeAttached();
  await expect
    .poll(async () => (await expectRowRules(page, row)).shown)
    .toBeGreaterThan(before.shown);
});

test('Tasks: a long description beside a short title leaves room for whole chips', async ({
  page,
}) => {
  const task = {
    ...e2eTask(3, 'Hi'),
    links,
    description: 'A very long description that goes on and on '.repeat(20),
  };
  await mockApi(page, { tasks: [task] });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByRole('button', { name: 'With descriptions' }).click();
  const row = page.getByRole('link', { name: 'Hi' }).locator('xpath=ancestor::li[1]');
  await expect(row.locator('[data-part="description"]')).toBeVisible();
  const r = await expectRowRules(page, row);
  expect(r.shown).toBeGreaterThan(0);
  const desc = (await row.locator('[data-part="description"]').boundingBox())!;
  const main = (await row.locator('[data-part="main"]').boundingBox())!;
  expect(desc.x + desc.width).toBeLessThanOrEqual(main.x + main.width + 0.5);
});
