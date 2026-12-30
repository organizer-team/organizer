import { expect, test, type Page } from '@playwright/test';
import { e2eArea, e2eProject, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// Projects (Active) and Areas in two independent card columns (2026-12-29): no gap under a short
// card, and a card dragged from the left column into the right one stays there after a reload. At
// 390 px the columns stack: the left group, a thin divider, then the right group.

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
});

const LONG =
  'A long description that wraps over several lines on a card, so this card is much taller than the short one beside it in the other column.';

/** Left: Tall, Small; right: Short, Last. */
function cards(kind: 'project' | 'area') {
  const make = kind === 'project' ? e2eProject : e2eArea;
  return [
    { ...make(1, 'Tall'), description: LONG, column: 0, position: 'a1' },
    { ...make(2, 'Short'), column: 1, position: 'a1' },
    { ...make(3, 'Small'), column: 0, position: 'a2' },
    { ...make(4, 'Last'), column: 1, position: 'a2' },
  ];
}

const card = (page: Page, id: string) => page.locator(`[data-sort-id="${id}"]`);

async function box(page: Page, id: string) {
  const b = await card(page, id).boundingBox();
  if (!b) throw new Error(`no box for ${id}`);
  return b;
}

for (const width of [1440, 390]) {
  for (const kind of ['project', 'area'] as const) {
    const path = kind === 'project' ? 'projects' : 'areas';
    const label = kind === 'project' ? 'Active projects' : 'Areas';

    test(`${width} px ${path}: no gap under a short card; drag left → right, reload, it stays`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      const data = cards(kind);
      const [tall, short, small, last] = data.map((c) => c.id) as [string, string, string, string];
      const api = await mockApi(page, kind === 'project' ? { projects: data } : { areas: data });
      await page.goto(`/s/${FAMILY}/${path}`);
      const list = page.getByRole('list', { name: label });
      await expect(card(page, last)).toBeVisible();
      await expect(list).toHaveAttribute('data-layout', width === 390 ? 'one' : 'two');

      // each column stacks its cards directly: the next card's top = the previous bottom + 16 px gap
      const [t, s, sm, l] = [
        await box(page, tall),
        await box(page, short),
        await box(page, small),
        await box(page, last),
      ];
      expect(t.height).toBeGreaterThan(s.height + 20);
      expect(Math.abs(sm.y - (t.y + t.height + 16))).toBeLessThanOrEqual(1);
      expect(Math.abs(l.y - (s.y + s.height + 16))).toBeLessThanOrEqual(1);
      const divider = list.locator('[data-part="column-divider"]');
      if (width === 1440) {
        // side by side: the right column's second card sits right under the short one, not
        // under the tall card's row
        expect(s.x).toBeGreaterThan(t.x + t.width);
        expect(l.y).toBeLessThan(t.y + t.height);
        await expect(divider).toBeHidden();
      } else {
        // one column: the whole left group, the divider, then the right group
        expect(s.y).toBeGreaterThan(sm.y + sm.height);
        await expect(divider).toBeVisible();
        const d = (await divider.boundingBox())!;
        expect(d.y).toBeGreaterThan(sm.y + sm.height);
        expect(d.y + d.height).toBeLessThan(s.y);
      }

      // drag "Small" by its handle into the right column, under "Last"
      const handle = (await page.getByRole('button', { name: 'Reorder Small' }).boundingBox())!;
      const target = await box(page, last);
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
      await page.mouse.down();
      await page.mouse.move(handle.x + handle.width / 2 + 6, handle.y + handle.height / 2 + 6, {
        steps: 3,
      });
      await page.mouse.move(target.x + target.width / 2, target.y + target.height - 4, {
        steps: 12,
      });
      // live: the placeholder is already in the right column, no frame on a target card
      const placeholder = list.locator('[data-placeholder="true"]');
      await expect(placeholder).toHaveAttribute('data-sort-id', small);
      await expect(list.locator('[data-column="1"] [data-placeholder="true"]')).toHaveCount(1);
      await expect(page.locator('[data-drag-overlay]')).toBeVisible();
      await page.mouse.up();
      await expect(page.locator('[data-drag-overlay]')).toHaveCount(0);
      await expect
        .poll(() => api.writes.find((w) => w.path.endsWith(`/${small}/move`))?.body)
        .toMatchObject({ column: 1 });
      const right = list.locator('[data-column="1"] > [data-sort-id]');
      await expect(right).toHaveCount(3);
      await expect(right.last()).toHaveAttribute('data-sort-id', small);

      await page.reload();
      await expect(right).toHaveCount(3);
      await expect(right.last()).toHaveAttribute('data-sort-id', small);
      await expect(list.locator('[data-column="0"] > [data-sort-id]')).toHaveCount(1);
    });
  }
}
