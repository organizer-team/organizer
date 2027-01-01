import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAMILY, e2eEvent, e2eTask, mockApi, mockOidc, signedIn } from './mock.ts';

// Item panel fields (2026-12-29): bare fields whose text starts on one vertical line (the title's),
// no border or fill at rest, the focus ring on keyboard focus; at 390 px labels above the fields
// and a date never cut.

const S = `/s/${FAMILY}`;
const NOW = '2026-12-22T10:00:00.000Z';
const TODAY = NOW.slice(0, 10);
const task = e2eTask(1, 'Shortlist three flats');
const event = e2eEvent(1, 'School run', `${TODAY}T08:00`, `${TODAY}T08:30`);

test.use({ locale: 'en-US', timezoneId: 'UTC' });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(NOW));
  await signedIn(page);
  await mockOidc(page);
  await mockApi(page, { familyRole: 'owner', now: NOW, tasks: [task], events: [event] });
});

/** Where a field's text starts: a button's value text, else the box plus its left padding. */
const textX = (field: Locator) =>
  field.evaluate((el) => {
    const text = el.querySelector('[data-field-text]');
    if (text) {
      const range = document.createRange();
      range.selectNodeContents(text);
      return Math.round(range.getBoundingClientRect().left);
    }
    const cs = getComputedStyle(el);
    return Math.round(
      el.getBoundingClientRect().left + parseFloat(cs.paddingLeft) + parseFloat(cs.borderLeftWidth),
    );
  });

async function openTask(page: Page) {
  await page.goto(`${S}/tasks/${task.id}`);
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  await expect(sheet.getByRole('group', { name: 'Status' })).toBeVisible();
  return sheet;
}

// Only at 390 px: at 1440 the Status value sits in the 112 px field column (labels beside the
// fields above 600 px), so it cannot share the title's x; reported to the manager as a conflict.
for (const [width, height] of [[390, 844]] as const)
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height } });

    test('task panel: title, Status value and Description placeholder start at the same x', async ({
      page,
    }) => {
      const sheet = await openTask(page);
      const title = sheet.getByLabel('Title');
      const assignee = sheet.getByRole('combobox', { name: 'Assignee' });
      const description = sheet.getByPlaceholder('Add a description');
      const x = await textX(title);
      expect(await textX(assignee)).toBe(x);
      expect(await textX(description)).toBe(x);
    });
  });

test.describe('1440 px', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('no border, fill, outline, or box-shadow in default, hover, and focused states', async ({
    page,
  }) => {
    const sheet = await openTask(page);
    const assignee = sheet.getByRole('combobox', { name: 'Assignee' });
    const look = () =>
      assignee.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          border: cs.borderLeftColor,
          background: cs.backgroundColor,
          outline: cs.outlineStyle,
          shadow: cs.boxShadow,
        };
      });
    const expectSeamless = (state: Awaited<ReturnType<typeof look>>) => {
      expect(state.border).toBe('rgba(0, 0, 0, 0)');
      expect(state.background).toBe('rgba(0, 0, 0, 0)');
      expect(state.outline).toBe('none');
      expect(state.shadow).toBe('none');
    };
    expectSeamless(await look());
    await assignee.hover();
    expectSeamless(await look());
    await assignee.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(assignee).toBeFocused();
    expectSeamless(await look());
  });

  test('a long title wraps and grows (no clipping, no inner scroll)', async ({ page }) => {
    const sheet = await openTask(page);
    const title = sheet.getByLabel('Title');
    const before = (await title.boundingBox())!.height;
    await title.click();
    await title.fill('A very long task title '.repeat(8).trim());
    await expect.poll(async () => (await title.boundingBox())!.height).toBeGreaterThan(before * 2);
    expect(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
  });
});

test.describe('390 px', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('event panel: labels above, the Starts date shows its full value next to the time', async ({
    page,
  }) => {
    await page.goto(`${S}/agenda/events/${event.id}`);
    const sheet = page.getByRole('dialog', { name: 'Event details' });
    const date = sheet.getByLabel('Start date');
    const time = sheet.getByLabel('Start time');
    await expect(date).toBeVisible();
    expect(await date.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await time.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    const d = (await date.boundingBox())!;
    const t = (await time.boundingBox())!;
    // one row: the date takes the rest, the time its natural width
    expect(Math.abs(d.y - t.y)).toBeLessThanOrEqual(1);
    expect(d.width).toBeGreaterThan(t.width);
    // the label is above its field
    const label = (await sheet.getByText('Starts', { exact: true }).boundingBox())!;
    expect(label.y + label.height).toBeLessThanOrEqual(d.y + 1);
  });
});

test.describe('repeat editor inside a panel', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('keeps its framed fields; "On date" is not cut at 390 px', async ({ page }) => {
    const sheet = await openTask(page);
    await sheet.getByRole('button', { name: /^Repeat:/ }).click();
    const editor = sheet.getByRole('dialog', { name: 'Repeat' });
    await editor.getByRole('radio', { name: 'Custom' }).check();
    const every = editor.getByLabel('Every');
    // the popover's controls are not bare panel fields
    expect(await every.evaluate((el) => getComputedStyle(el).borderLeftColor)).not.toBe(
      'rgba(0, 0, 0, 0)',
    );
    await editor.getByRole('radio', { name: 'On date' }).check();
    const until = editor.getByLabel('End date');
    await until.fill('2027-03-31');
    expect(await until.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await until.evaluate((el) => getComputedStyle(el).borderLeftColor)).not.toBe(
      'rgba(0, 0, 0, 0)',
    );
  });

  test('the new-event form: every input shows its full value', async ({ page }) => {
    await page.goto(`${S}/agenda/events/new`);
    const title = page.getByPlaceholder('Event title');
    await expect(title).toBeVisible();
    const inputs = page.locator('[data-panel-fields] input:visible');
    expect(await inputs.count()).toBeGreaterThan(0);
    const cut = await inputs.evaluateAll((els) =>
      els
        .filter((el) => (el as HTMLInputElement).type !== 'checkbox')
        .filter((el) => el.scrollWidth > el.clientWidth)
        .map((el) => el.getAttribute('aria-label') ?? el.id),
    );
    expect(cut).toEqual([]);
  });
});
