import { expect, test, type Locator, type Page } from '@playwright/test';
import { e2eInbox, e2eProject, e2eTask, FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// Narrow screens (2026-12-29, a ~390 px phone): menus never leave the screen. Below 600 px every ⋯
// menu is a bottom sheet and "Change type" drills down in place; on wide screens the flyout
// submenu flips or shifts instead of being cut.

const NOW = '2026-12-22T15:30:00.000Z';
test.use({ timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.clock.setFixedTime(new Date(NOW));
});

const filed = { ...e2eTask(1, 'Dentist with Maya'), home: 'tasks', dueDate: '2026-12-23' };

async function expectInViewport(page: Page, items: Locator) {
  const size = page.viewportSize()!;
  const n = await items.count();
  expect(n).toBeGreaterThan(0);
  for (let i = 0; i < n; i++) {
    const box = (await items.nth(i).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
  }
}

test('390 px: a task row ⋯ › Change type opens in a bottom sheet with every option on screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, { now: NOW, tasks: [{ ...filed }] });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByRole('button', { name: 'Actions for Dentist with Maya' }).click();
  const sheet = page.getByRole('dialog', { name: 'Actions for Dentist with Maya' });
  await sheet.getByRole('button', { name: 'Change type' }).click();
  const group = sheet.getByRole('group', { name: 'Change type' });
  await expect(group.getByText('It will move back to the Inbox')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Back' })).toBeFocused();
  const options = group.getByRole('button');
  await expect(options).toHaveText([/^Event/, 'Document', 'Inbox entry']);
  await expectInViewport(page, options);
  await expectInViewport(page, group.getByText('It will move back to the Inbox'));
  // Back returns to the menu; Escape closes it and focus returns to the ⋯ button
  await sheet.getByRole('button', { name: 'Back' }).click();
  await expect(sheet.getByRole('button', { name: 'Change type' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: 'Actions for Dentist with Maya' })).toBeFocused();
});

test('600 px: the Change type flyout is never cut', async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await mockApi(page, { now: NOW, tasks: [{ ...filed }] });
  await page.goto(`/s/${FAMILY}/tasks`);
  await page.getByRole('button', { name: 'Actions for Dentist with Maya' }).click();
  await page.getByRole('menuitem', { name: 'Change type' }).click();
  const sub = page.getByRole('menu', { name: 'Change type' });
  await expect(sub.getByRole('menuitem')).toHaveCount(3);
  await expectInViewport(page, sub.getByRole('menuitem'));
});

test('390 px: Inbox rows put Type and Ready on their own line, in halves', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  // an entry without a type: its disabled Ready must not let the tap through to the row's link
  const untyped = {
    ...(e2eInbox()[0] as object),
    id: '00000000-0000-4000-8000-000000007099',
    type: 'inbox',
    title: 'Gym membership',
    description: '',
  };
  await mockApi(page, { now: NOW, inbox: [untyped, ...e2eInbox()] });
  await page.goto(`/s/${FAMILY}/inbox`);
  const row = page
    .getByRole('region', { name: 'Inbox items' })
    .getByRole('listitem')
    .filter({ hasText: 'Renew bike insurance' });
  const type = row.getByRole('button', { name: 'Type: Task, change' });
  const ready = row.getByRole('button', { name: 'Ready: Renew bike insurance' });
  const title = row.getByRole('link', { name: 'Renew bike insurance' });
  const [t, r, l] = [
    (await type.boundingBox())!,
    (await ready.boundingBox())!,
    (await title.boundingBox())!,
  ];
  expect(t.y).toBeGreaterThan(l.y + l.height - 1);
  expect(Math.round(t.y)).toBe(Math.round(r.y));
  expect(Math.round(t.height)).toBe(44);
  expect(Math.abs(t.width - r.width)).toBeLessThanOrEqual(1);
  expect(r.x + r.width).toBeLessThanOrEqual(390);
  expect(l.width).toBeGreaterThan(100);
  const disabled = page.getByRole('button', { name: 'Ready: Gym membership' });
  await expect(disabled).toBeDisabled();
  // force: a mouse click at its centre, whatever is on top there (it must be the button)
  await disabled.click({ force: true });
  await expect(page).toHaveURL(new RegExp(`/s/${FAMILY}/inbox$`));
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

// Whole-row tap (2026-12-29): a tap on a row's empty area opens the item; its controls keep their
// own action and do not open it.
for (const width of [390, 1440])
  test(`${width} px: a Tasks row opens from its empty area; its controls do not open it`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const plain = { ...e2eTask(2, 'Buy tape'), home: 'tasks' };
    const linked = {
      ...e2eTask(3, 'Pack books'),
      home: 'tasks',
      links: [{ id: e2eProject(1, 'Move').id, title: 'Move', kind: 'project' }],
    };
    await mockApi(page, { now: NOW, tasks: [plain, linked], projects: [e2eProject(1, 'Move')] });
    const list = `/s/${FAMILY}/tasks`;
    await page.goto(list);
    const row = (title: string) =>
      page.locator('li').filter({ has: page.getByRole('link', { name: title, exact: true }) });
    // the empty area right of the title
    const titleLink = page.getByRole('link', { name: 'Buy tape' });
    await expect(titleLink).toBeVisible();
    const title = (await titleLink.boundingBox())!;
    const box = (await row('Buy tape').boundingBox())!;
    await row('Buy tape').click({
      position: { x: title.x + title.width - box.x + 12, y: box.height / 2 },
    });
    await expect(page).toHaveURL(new RegExp(`/tasks/${plain.id}$`));
    await page.goto(list);
    // the checkbox completes it and stays on the list
    await row('Buy tape').getByRole('checkbox', { name: 'Done: Buy tape' }).click();
    await expect(row('Buy tape').getByRole('checkbox')).toBeChecked();
    await expect(page).toHaveURL(new RegExp(`${list}$`));
    // the ⋯ menu opens its menu (a sheet when narrow), not the task
    await row('Pack books').getByRole('button', { name: 'Actions for Pack books' }).click();
    await expect(
      width < 600
        ? page.getByRole('dialog', { name: 'Actions for Pack books' })
        : page.getByRole('menu'),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${list}$`));
    await page.keyboard.press('Escape');
    // on narrow screens, Compact view hides metadata (#50); switch to With descriptions to reveal chips
    if (width < 600) {
      await expect(row('Pack books').getByRole('link', { name: 'Move' })).toBeHidden();
      await page.getByRole('button', { name: /^Filters/ }).click();
      const sheet = page.getByRole('dialog', { name: 'Filters' });
      await sheet.getByRole('button', { name: 'With descriptions' }).click();
      await sheet.getByRole('button', { name: /^Show / }).click();
    }
    // a chip that is a link goes to its own page
    await row('Pack books').getByRole('link', { name: 'Move' }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${e2eProject(1, 'Move').id}$`));
  });
