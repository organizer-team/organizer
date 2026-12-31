import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  FAMILY,
  e2eArea,
  e2eEvent,
  e2eInbox,
  e2eProject,
  e2eTask,
  mockApi,
  mockOidc,
  signedIn,
} from './mock.ts';

// One set of form controls, one page width, one header-action style (the consistency pass):
// - the text inside every field starts 12 px (± 1) inside its outer edge, an icon 12 px inside it
//   (item panels: bare fields, the text on the edge);
// - the controls of a field column (FieldRow) share one left edge;
// - the page title starts at the same x on every regular page;
// - every page-header action is the same secondary (outline) Button, 40 px high.

const S = `/s/${FAMILY}`;
const NOW = '2026-12-22T10:00:00.000Z';
const TODAY = NOW.slice(0, 10);
const tasks = [{ ...e2eTask(1, 'Shortlist three flats'), dueDate: TODAY }, e2eTask(2, 'Pack')];
const events = [e2eEvent(1, 'School run', `${TODAY}T08:00`, `${TODAY}T08:30`)];

test.use({ locale: 'en-US', timezoneId: 'UTC', viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await signedIn(page);
  await mockOidc(page);
  await page.addInitScript((id) => localStorage.setItem('organizer.lastSpaceId', id), FAMILY);
  await mockApi(page, {
    familyRole: 'owner',
    now: NOW,
    projects: [e2eProject(1, 'Move house')],
    areas: [e2eArea(1, 'Home')],
    tasks,
    events,
    inbox: e2eInbox(),
  });
});

const INSET = 12;

/**
 * Every framed control's text inset and, per field column, the first control's x.
 * - A button field (Select, FieldButton): the rect of its value text (a Range over the text node).
 * - A field with an overlay text (the task sheet's Due, `data-testid="due-text"`): that text's rect.
 * - A field with an icon: the icon's offset from the outer edge.
 * - A native input or textarea: its text is not in the DOM, so padding + border (computed style).
 */
async function measure(scope: Locator) {
  return scope.evaluate((root) => {
    const visible = (el: Element) => el.getClientRects().length > 0;
    const controls = [...root.querySelectorAll<HTMLElement>('[data-control="field"]')].filter(
      visible,
    );
    const textLeft = (el: Element): number | null => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!n.textContent?.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(n);
        const r = range.getBoundingClientRect();
        if (r.width > 0) return r.left;
      }
      return null;
    };
    const insets = controls.map((el) => {
      const box = el.getBoundingClientRect();
      const name =
        el.getAttribute('aria-label') || el.id || el.textContent?.trim().slice(0, 30) || '';
      const wrap = el.parentElement;
      const icon =
        el.querySelector<HTMLElement>('[data-field-icon]') ??
        wrap?.querySelector<HTMLElement>(':scope > [data-field-icon]') ??
        null;
      // an item panel hides a leading icon (bare fields): measure the text then
      if (icon && icon.getClientRects().length > 0)
        return { name, kind: 'icon', inset: icon.getBoundingClientRect().left - box.left };
      const overlay = wrap?.querySelector<HTMLElement>(':scope > [data-testid="due-text"]');
      const text = el.querySelector<HTMLElement>('[data-field-text]') ?? overlay ?? null;
      const left = text ? textLeft(text) : null;
      if (left !== null) return { name, kind: 'text', inset: left - box.left };
      const cs = getComputedStyle(el);
      return {
        name,
        kind: 'css',
        inset: parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth),
      };
    });
    // the first control of each column that sits in its first track
    const columns = [...root.querySelectorAll<HTMLElement>('[data-field-column]')]
      .map((col) =>
        [...col.querySelectorAll<HTMLElement>('[data-control="field"]')].find(
          (el) => visible(el) && !el.closest('[data-field-track]'),
        ),
      )
      .filter((el): el is HTMLElement => el !== undefined)
      .map((el) => el.getBoundingClientRect().left);
    return { insets, columns };
  });
}

async function expectConsistent(
  scope: Locator,
  minControls: number,
  minColumns = 0,
  inset = INSET,
) {
  const { insets, columns } = await measure(scope);
  expect(insets.length).toBeGreaterThanOrEqual(minControls);
  for (const i of insets)
    expect(
      Math.abs(i.inset - inset),
      `${i.kind} inset of ${i.name}: ${i.inset}`,
    ).toBeLessThanOrEqual(1);
  expect(columns.length).toBeGreaterThanOrEqual(minColumns);
  for (const x of columns) expect(Math.abs(x - columns[0]!)).toBeLessThanOrEqual(1);
}

test.describe('field insets and field columns', () => {
  test('task sheet', async ({ page }) => {
    await page.goto(`${S}/tasks/${tasks[0]!.id}`);
    const sheet = page.getByRole('dialog', { name: 'Task details' });
    await expect(sheet.getByRole('combobox', { name: 'Status' })).toBeVisible();
    // title, status, due, assignee, repeat, description; item panels have bare fields: the text
    // on the field's own edge (inset 0, 2026-12-29)
    await expectConsistent(sheet, 6, 4, 0);
  });

  test('event sheet', async ({ page }) => {
    await page.goto(`${S}/agenda/events/${events[0]!.id}`);
    const sheet = page.getByRole('dialog', { name: 'Event details' });
    await expect(sheet.getByLabel('Start date')).toBeVisible();
    // title, start date and time, end time, repeat, location, description; the Ends column holds only the end time, in the second track
    await expectConsistent(sheet, 6, 3, 0);
  });

  test('settings', async ({ page }) => {
    await page.goto('/settings/profile');
    await expect(page.getByLabel('Display name in Organizer')).toBeVisible();
    await expectConsistent(page.locator('main'), 1);
  });

  test('create dialog (New project)', async ({ page }) => {
    await page.goto(`${S}/projects`);
    await page.getByRole('button', { name: 'New project' }).click();
    const dialog = page.getByRole('dialog', { name: 'New project' });
    await expect(dialog.getByLabel('Title')).toBeVisible();
    await expectConsistent(dialog, 3);
  });
});

test('a Select near the bottom of the task sheet floats over it', async ({ page }) => {
  // a short window: the Assignee list has no room below and must not grow the scroll area
  await page.setViewportSize({ width: 1440, height: 560 });
  await page.goto(`${S}/tasks/${tasks[0]!.id}`);
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  const scroller = sheet.locator(':scope > div.overflow-y-auto');
  const assignee = sheet.getByRole('combobox', { name: 'Assignee' });
  await expect(assignee).toBeVisible();
  await assignee.scrollIntoViewIfNeeded();
  const before = await scroller.evaluate((el) => el.scrollHeight);
  await assignee.click();
  const list = page.getByRole('listbox', { name: 'Assignee' });
  await expect(list).toBeVisible();
  expect(await scroller.evaluate((el) => el.scrollHeight)).toBe(before);
  const box = (await list.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(560);
  // the list is part of the sheet (its modal layer): choosing works, the sheet stays open
  await list.getByRole('option').first().click();
  await expect(list).toBeHidden();
  await expect(sheet).toBeVisible();
});

test('a Select inside a Modal (Link area) opens right under its field', async ({ page }) => {
  await page.goto(`${S}/projects/${e2eProject(1, 'Move house').id}`);
  await page.getByRole('button', { name: 'Link area' }).click();
  const dialog = page.getByRole('dialog', { name: 'Link area' });
  const box = dialog.getByRole('combobox', { name: 'Area' });
  await box.click();
  const list = page.getByRole('listbox', { name: 'Area' });
  await expect(list).toBeVisible();
  const b = (await box.boundingBox())!;
  const l = (await list.boundingBox())!;
  expect(Math.abs(l.x - b.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(l.y - (b.y + b.height))).toBeLessThanOrEqual(4);
  expect(l.y + l.height).toBeLessThanOrEqual(900);
  await expect(dialog).toBeVisible();
  // choose, then open again at the same spot: placed again, not left at the probe position
  await list.getByRole('option').first().click();
  await expect(list).toBeHidden();
  await box.click();
  await expect(list).toBeVisible();
  const again = (await list.boundingBox())!;
  expect(Math.abs(again.x - b.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(again.y - (b.y + b.height))).toBeLessThanOrEqual(4);
});

test('a Select in the task sheet follows its field when the sheet scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await page.goto(`${S}/tasks/${tasks[0]!.id}`);
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  const scroller = sheet.locator(':scope > div.overflow-y-auto');
  const status = sheet.getByRole('combobox', { name: 'Status' });
  await expect(status).toBeVisible();
  await status.click();
  const list = page.getByRole('listbox', { name: 'Status' });
  await expect(list).toBeVisible();
  // a small scroll that keeps the field in view
  await scroller.evaluate((el) => el.scrollBy(0, 40));
  expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const b = (await status.boundingBox())!;
      const l = (await list.boundingBox())!;
      return Math.abs(l.x - b.x) <= 1 && Math.abs(l.y - (b.y + b.height)) <= 4;
    })
    .toBe(true);
  await expect(list).toBeVisible();
});

const titled: [string, string][] = [
  ['Inbox', `${S}/inbox`],
  ['Agenda', `${S}/agenda`],
  ['Tasks', `${S}/tasks`],
  ['Projects', `${S}/projects`],
  ['Areas', `${S}/areas`],
  ['Resources', `${S}/resources`],
  ['Archive', `${S}/archive`],
  ['Trash', `${S}/trash`],
  ['Search', `${S}/search`],
  ['Settings', '/settings/profile'],
];

async function titleX(page: Page, path: string): Promise<number> {
  await page.goto(path);
  const h1 = page.getByRole('heading', { level: 1 }).first();
  await expect(h1).toBeVisible();
  const box = await h1.boundingBox();
  return box!.x;
}

for (const width of [1440, 1920])
  test(`the page title starts at the same x on every page at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const xs: [string, number][] = [];
    for (const [name, path] of titled) xs.push([name, await titleX(page, path)]);
    const first = xs[0]![1];
    for (const [name, x] of xs)
      expect(Math.abs(x - first), `${name}: ${x} vs ${first}`).toBeLessThanOrEqual(1);
  });

const headerPages: [string, string[]][] = [
  [`${S}/inbox`, ['File all ready · 4', 'Select']],
  [`${S}/agenda`, ['Open Calendar']],
  [`${S}/tasks`, ['Select', 'New task']],
  [`${S}/projects`, ['New project']],
  [`${S}/areas`, ['New area']],
  [`${S}/projects/${e2eProject(1, 'Move house').id}`, ['Complete', 'Actions for Move house']],
  [`${S}/areas/${e2eArea(1, 'Home').id}`, ['Actions for Home']],
  [`${S}/resources`, ['New folder']],
  [`${S}/archive`, []],
  [`${S}/trash`, ['Empty trash']],
  [`${S}/calendar`, ['New event']],
];

test('every header action is the same secondary Button, 40 px high, at the right end, centred on the title', async ({
  page,
}) => {
  const seen: string[] = [];
  for (const [path, names] of headerPages) {
    await page.goto(path);
    const h1 = page.getByRole('heading', { level: 1 }).first();
    await expect(h1).toBeVisible();
    const area = page.getByTestId('page-header-actions');
    for (const name of names)
      await expect(
        area.getByRole('button', { name }).or(area.getByRole('link', { name })),
      ).toBeVisible();
    if ((await area.count()) === 0) continue;
    const actions = area.locator('[data-header-action]');
    // nothing but header actions among the header's buttons and links
    expect(await area.locator('button, a').count(), path).toBe(await actions.count());
    // an inline-edit title (project and area pages) is the visible title there
    const editor = page.locator('header textarea').first();
    const title = (
      (await editor.count()) > 0 ? await editor.boundingBox() : await h1.boundingBox()
    )!;
    const container = (await page.getByTestId('page-container').first().boundingBox())!;
    const items = await area.locator(':scope > *').all();
    for (const a of await actions.all()) {
      const box = (await a.boundingBox())!;
      const text = ((await a.textContent()) || (await a.getAttribute('aria-label')) || '').trim();
      seen.push(text);
      expect(box.height, `${text} on ${path}`).toBe(40);
      expect(await a.getAttribute('data-variant'), `${text} on ${path}`).toBe('secondary');
      expect(
        Math.abs(box.y + box.height / 2 - (title.y + title.height / 2)),
        `${text} centred on the title on ${path}`,
      ).toBeLessThanOrEqual(2);
    }
    // the exact actions in their order: secondary actions first, the creation action ("New …") last
    const order = await actions.evaluateAll((els) =>
      els.map((el) => (el.textContent?.trim() || el.getAttribute('aria-label')) ?? ''),
    );
    expect(order, `header actions on ${path}`).toEqual(names);
    const created = order.findIndex((t) => t.startsWith('New '));
    if (created >= 0) expect(created, `creation action last on ${path}`).toBe(order.length - 1);
    // the last item (an action or the Archive filter) ends at the container's right edge
    const last = (await items.at(-1)!.boundingBox())!;
    expect(
      Math.abs(last.x + last.width - (container.x + container.width)),
      path,
    ).toBeLessThanOrEqual(1);
  }
  expect(seen).toEqual(
    expect.arrayContaining([
      'Select',
      'Open Calendar',
      'New task',
      'New project',
      'New area',
      'New folder',
      'New event',
      'Empty trash',
      'Complete',
      'Actions for Move house',
      'Actions for Home',
    ]),
  );
});
