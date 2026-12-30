import { expect, test, type Page } from '@playwright/test';
import { FAMILY, mockApi, mockOidc, signedIn } from './mock.ts';

// The on-screen keyboard (2026-12-30): every bottom sheet stays inside the VISUAL viewport. A phone
// (390 × 844); the keyboard is emulated by an init script that replaces `window.visualViewport`
// with a controllable one (`__keyboard(px)` shrinks its height by px and fires `resize`, as Android
// Chrome and iOS Safari do while `innerHeight` stays). The sheet's top, its handle and the focused
// field must stay inside the shrunken viewport, for the event, task and Inbox panels.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test.beforeEach(async ({ page }) => {
  await signedIn(page);
  await mockOidc(page);
  await page.addInitScript(() => {
    const vv = new EventTarget();
    let keyboard = 0;
    Object.defineProperties(vv, {
      height: { get: () => window.innerHeight - keyboard },
      width: { get: () => window.innerWidth },
      offsetTop: { value: 0 },
      offsetLeft: { value: 0 },
      pageTop: { get: () => window.scrollY },
      pageLeft: { value: 0 },
      scale: { value: 1 },
    });
    Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => vv });
    (window as unknown as { __keyboard: (px: number) => void }).__keyboard = (px) => {
      keyboard = px;
      vv.dispatchEvent(new Event('resize'));
    };
  });
});

const KEYBOARD = 340;

async function openKeyboard(page: Page) {
  await page.evaluate((px) => {
    (window as unknown as { __keyboard: (px: number) => void }).__keyboard(px);
  }, KEYBOARD);
}

/** The sheet, its handle and the focused field lie inside the visible part above the keyboard. */
async function expectInsideVisual(page: Page, dialog: string) {
  const visible = 844 - KEYBOARD;
  const sheet = page.getByRole('dialog', { name: dialog });
  await expect(sheet).toHaveAttribute('data-keyboard', '');
  await expect
    .poll(async () => {
      const b = await sheet.boundingBox();
      return b ? Math.round(b.y + b.height) : -1;
    })
    .toBeLessThanOrEqual(visible);
  const box = (await sheet.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  const handle = (await sheet.locator('[data-sheet-handle]').boundingBox())!;
  expect(handle.y).toBeGreaterThanOrEqual(0);
  expect(handle.y + handle.height).toBeLessThanOrEqual(visible);
  const focused = await page.evaluate(() => {
    const r = document.activeElement!.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, scrollY: window.scrollY };
  });
  expect(focused.top).toBeGreaterThanOrEqual(box.y);
  expect(focused.bottom).toBeLessThanOrEqual(visible);
  // the page itself never scrolled
  expect(focused.scrollY).toBe(0);
}

test('event panel (create in Calendar): header, handle and the focused title stay above the keyboard', async ({
  page,
}) => {
  await mockApi(page);
  await page.goto(`/s/${FAMILY}/calendar/events/new`);
  const sheet = page.getByRole('dialog', { name: 'Event details' });
  const title = sheet.getByRole('textbox', { name: 'Title', exact: true });
  await title.focus();
  await expect(title).toBeFocused();
  await openKeyboard(page);
  await expectInsideVisual(page, 'Event details');
  await expect(sheet.getByRole('button', { name: 'Close event' })).toBeInViewport();
});

test('task panel (new task): the focused title stays above the keyboard', async ({ page }) => {
  await mockApi(page);
  await page.goto(`/s/${FAMILY}/tasks/new`);
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  const title = sheet.getByRole('textbox', { name: 'Title', exact: true });
  await title.focus();
  await expect(title).toBeFocused();
  await openKeyboard(page);
  await expectInsideVisual(page, 'Task details');
});

test('Inbox panel: the focused title stays above the keyboard', async ({ page }) => {
  const TS = '2026-12-01T10:00:00.000Z';
  const entry = {
    id: '00000000-0000-4000-8000-000000007100',
    spaceId: FAMILY,
    version: 1,
    createdAt: TS,
    updatedAt: TS,
    createdBy: null,
    updatedBy: null,
    archivedAt: null,
    archivedBy: null,
    type: 'inbox',
    home: 'inbox',
    folderId: null,
    position: 'a0',
    title: 'Call the plumber',
    description: '',
    links: [],
  };
  await mockApi(page, { inbox: [entry] });
  await page.goto(`/s/${FAMILY}/inbox/items/${entry.id}`);
  const sheet = page.getByRole('dialog', { name: 'Inbox entry' });
  const title = sheet.getByRole('textbox', { name: 'Title', exact: true });
  await title.focus();
  await expect(title).toBeFocused();
  await openKeyboard(page);
  await expectInsideVisual(page, 'Inbox entry');
  // closing the keyboard puts the sheet back on the bottom edge
  await page.evaluate(() =>
    (window as unknown as { __keyboard: (px: number) => void }).__keyboard(0),
  );
  await expect(sheet).not.toHaveAttribute('data-keyboard', '');
});
