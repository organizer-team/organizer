import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAMILY, e2eTask, mockApi, mockOidc, signedIn } from './mock.ts';

// The app's date picker and the routine "Ask me" sheet (2026-12-30): completing an `ask` routine
// offers By schedule / From completion / Pick a date / No date, each sends its body; the open
// calendar lies wholly inside the viewport at 1440 × 900 and 390 × 844. And the scrim of the sheet,
// the search palette and the drawer is black at 55 % in Light and Dark (Calm and Vivid).

test.use({ timezoneId: 'UTC', locale: 'en-US' });

const today = () => new Date().toISOString().slice(0, 10);
const plus = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const routine = () => ({
  ...e2eTask(1, 'Water the plants'),
  dueDate: today(),
  repeatRule: 'FREQ=DAILY;INTERVAL=7',
  repeatStart: today(),
  repeatMode: 'ask',
});

async function expectInside(page: Page, l: Locator) {
  const b = (await l.boundingBox())!;
  const v = page.viewportSize()!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.y).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(v.width);
  expect(b.y + b.height).toBeLessThanOrEqual(v.height);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
])
  test.describe(`${viewport.width} × ${viewport.height}`, () => {
    test.use({ viewport });

    test('complete an "Ask me" routine with each choice', async ({ page }) => {
      await signedIn(page);
      await mockOidc(page);
      const api = await mockApi(page, { tasks: [routine()] });
      await page.goto(`/s/${FAMILY}/tasks`);
      const completes = () =>
        api.writes.filter((w) => w.path.endsWith('/complete')).map((w) => w.body);

      const ask = async () => {
        await page.getByRole('checkbox', { name: 'Done: Water the plants' }).click();
        const sheet = page.getByRole('dialog', { name: 'Next due date' });
        await expect(sheet).toBeVisible();
        return sheet;
      };

      // By schedule (the default): nextDueDate omitted
      let sheet = await ask();
      await expect(sheet.getByRole('radio', { name: /By schedule/ })).toBeChecked();
      await expect(sheet.getByRole('radio', { name: /From completion/ })).toBeVisible();
      await sheet.getByRole('button', { name: 'Complete' }).click();
      await expect(sheet).toBeHidden();
      await expect.poll(() => completes().length).toBe(1);
      expect(completes()[0]).not.toHaveProperty('nextDueDate');

      // From completion: one step from today
      sheet = await ask();
      await sheet.getByRole('radio', { name: /From completion/ }).check();
      await sheet.getByRole('button', { name: 'Complete' }).click();
      await expect.poll(() => completes().length).toBe(2);
      expect(completes()[1]).toMatchObject({ nextDueDate: plus(today(), 7) });

      // Pick a date: the calendar opens inline, inside the viewport
      sheet = await ask();
      await sheet.getByRole('radio', { name: /Pick a date/ }).check();
      await sheet.getByRole('button', { name: 'Open calendar' }).click();
      const grid = sheet.getByRole('grid');
      await expect(grid).toBeVisible();
      await expectInside(page, sheet.locator('[data-calendar]'));
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Enter');
      await expect(grid).toBeHidden();
      await sheet.getByRole('button', { name: 'Complete' }).click();
      await expect.poll(() => completes().length).toBe(3);
      expect(completes()[2]).toMatchObject({ nextDueDate: plus(today(), 2) });

      // No date: null
      sheet = await ask();
      await sheet.getByRole('radio', { name: /No date/ }).check();
      await sheet.getByRole('button', { name: 'Complete' }).click();
      await expect.poll(() => completes().length).toBe(4);
      expect(completes()[3]).toMatchObject({ nextDueDate: null });
    });
  });

test.describe('1440 × 900, outside a sheet', () => {
  test.use({ viewport: { width: 1440, height: 900 } });
  test('the Activity range calendar is a popover inside the viewport, flipped up near the bottom', async ({
    page,
  }) => {
    await signedIn(page);
    await mockOidc(page);
    await mockApi(page, {});
    await page.goto(`/s/${FAMILY}/activity`);
    await page.getByRole('button', { name: /^Period/ }).click();
    await page.getByText('Custom range', { exact: true }).click();
    const to = page.getByRole('textbox', { name: 'To' });
    await expect(to).toBeVisible();
    await to.locator('xpath=..').getByRole('button', { name: 'Open calendar' }).click();
    const pop = page.locator('[data-date-popover]');
    await expect(pop).toBeVisible();
    await expect(pop).toHaveAttribute('data-side', 'bottom');
    await expectInside(page, pop);
    await page.keyboard.press('Escape');
    await expect(pop).toBeHidden();
    // the field moved 400 px down and the window ending 60 px under it: room above only, so
    // the calendar flips above the field
    await page.addStyleTag({ content: '[data-date-picker] { margin-top: 400px; }' });
    const fieldBox = (await to.boundingBox())!;
    expect(fieldBox.y).toBeGreaterThan(400);
    await page.setViewportSize({
      width: 1440,
      height: Math.round(fieldBox.y + fieldBox.height + 60),
    });
    await to.locator('xpath=..').getByRole('button', { name: 'Open calendar' }).click();
    await expect(pop).toBeVisible();
    await expect(pop).toHaveAttribute('data-side', 'top');
    await expectInside(page, pop);
    const popBox = (await pop.boundingBox())!;
    expect(popBox.y + popBox.height).toBeLessThanOrEqual(fieldBox.y);
  });
});

test.describe('390 × 844, the repeat editor', () => {
  test.use({ viewport: { width: 390, height: 844 } });
  test('the End date calendar inside the repeat popover of the task sheet stays inside the viewport', async ({
    page,
  }) => {
    await signedIn(page);
    await mockOidc(page);
    const task = { ...e2eTask(1, 'Pack the books'), dueDate: today() };
    await mockApi(page, { tasks: [task] });
    await page.goto(`/s/${FAMILY}/tasks/${task.id}`);
    const sheet = page.getByRole('dialog', { name: 'Task details' });
    await sheet.getByRole('button', { name: /^Repeat:/ }).click();
    const editor = sheet.getByRole('dialog', { name: 'Repeat' });
    await editor.getByRole('radio', { name: 'Daily' }).check();
    await editor.getByRole('radio', { name: 'On date' }).check();
    await editor.getByRole('button', { name: 'Open calendar' }).click();
    const cal = page.locator('[data-date-popover] [data-calendar]');
    await expect(cal).toBeVisible();
    await cal.scrollIntoViewIfNeeded();
    await expectInside(page, cal);
    // a day of it can be picked
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await expect(cal).toBeHidden();
    await expect(editor.getByRole('textbox', { name: 'End date' })).toHaveAttribute(
      'data-value',
      plus(today(), 1),
    );
  });
});

test.describe('the scrim is black at 55 % in every theme', () => {
  for (const theme of ['light', 'dark'])
    for (const style of ['calm', 'vivid'])
      test(`${theme} ${style}: sheet, palette, drawer`, async ({ page }) => {
        await signedIn(page);
        await mockOidc(page);
        await mockApi(page, { tasks: [routine()], theme, style });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`/s/${FAMILY}/tasks`);
        const scrim = page.locator('[data-overlay-scrim][data-state="open"]');
        const expectDark = async () => {
          await expect(scrim).toHaveCount(1);
          expect(await scrim.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
            'rgba(0, 0, 0, 0.55)',
          );
          await expect.poll(() => scrim.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
        };
        // the sheet ("Ask me")
        await page.getByRole('checkbox', { name: 'Done: Water the plants' }).click();
        await expect(page.getByRole('dialog', { name: 'Next due date' })).toBeVisible();
        await expectDark();
        await page.keyboard.press('Escape');
        await expect(scrim).toHaveCount(0);
        // the search palette
        await expect(
          page.getByRole('button', { name: /^(Search|Open navigation)/ }).first(),
        ).toBeVisible();
        await page.keyboard.press('Control+k');
        await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
        await expectDark();
        await page.keyboard.press('Escape');
        await expect(scrim).toHaveCount(0);
        // the drawer
        await page.getByRole('button', { name: 'Open navigation' }).click();
        await expect(page.getByRole('dialog', { name: 'Navigation' })).toBeVisible();
        await expectDark();
      });
});
