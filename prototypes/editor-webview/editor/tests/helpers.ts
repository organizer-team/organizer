import { expect, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
// window.__editorOutbox / __editor / __editorBridge are declared in src/ (same tsconfig).

export const baseUrl = () => process.env.EW_BASE_URL!;
export const wsUrl = () => process.env.EW_WS_URL!;

let counter = 0;
export const uniqueDoc = (info: TestInfo, tag: string) =>
  `${tag}-${info.project.name}-${info.workerIndex}-${Date.now()}-${counter++}`;

/** How a page is driven: a project's TestInfo, or the device settings of a context made outside the project. */
export type InputMode = TestInfo | { hasTouch: boolean | undefined };

export const isTouch = (mode: InputMode) =>
  Boolean("project" in mode ? mode.project.use.hasTouch : mode.hasTouch);

/** The project's `maxTouchPoints` option (tests/fixtures.ts); undefined when the project does not set it. */
export const configuredTouchPoints = (info: TestInfo) =>
  (info.project.use as { maxTouchPoints?: number }).maxTouchPoints;

/** Makes `navigator.maxTouchPoints` report `points` in every page of `context`, before any page script. */
export async function addTouchPointsOverride(context: BrowserContext, points: number | undefined) {
  if (points === undefined) return;
  await context.addInitScript((n: number) => {
    Object.defineProperty(Navigator.prototype, "maxTouchPoints", { configurable: true, get: () => n });
  }, points);
}

/** A second, independent browser context with the same device settings as the project. */
export async function newProjectContext(browser: Browser, info: TestInfo): Promise<BrowserContext> {
  const u = info.project.use;
  const context = await browser.newContext({
    viewport: u.viewport,
    userAgent: u.userAgent,
    deviceScaleFactor: u.deviceScaleFactor,
    isMobile: u.isMobile,
    hasTouch: u.hasTouch,
  });
  await addTouchPointsOverride(context, configuredTouchPoints(info));
  return context;
}

export function editorUrl(opts: { doc: string; token: string; readOnly?: boolean; theme?: "light" | "dark"; server?: string }) {
  const q = new URLSearchParams({ doc: opts.doc, token: opts.token, server: opts.server ?? wsUrl() });
  if (opts.readOnly) q.set("readOnly", "1");
  if (opts.theme) q.set("theme", opts.theme);
  return `${baseUrl()}/?${q}`;
}

export async function waitConnectedAndSynced(page: Page) {
  await page.waitForFunction(() =>
    window.__editorOutbox?.some((m) => m.type === "connection" && m.status === "connected"),
  );
  await page.waitForFunction(() => window.__editor?.provider?.synced === true);
  await expect(page.locator(".bn-editor")).toBeVisible();
}

export async function openEditor(page: Page, opts: Parameters<typeof editorUrl>[0]) {
  await page.goto(editorUrl(opts));
  await waitConnectedAndSynced(page);
}

/** Tap on touch projects, click otherwise. */
export async function press(locator: Locator, info: InputMode) {
  if (isTouch(info)) await locator.tap();
  else await locator.click();
}

/** Puts the caret at the end of the last block, by tap or click. */
export async function focusLastBlock(page: Page, info: InputMode) {
  const last = page.locator(".bn-editor .bn-block-content").last();
  await press(last, info);
  await page.keyboard.press("End");
}

export const docText = (page: Page) => page.locator(".bn-editor").innerText();

/** Creates a toggle list item through the slash menu, titled `title`, with one child `child`. */
export async function createToggleWithChild(page: Page, info: InputMode, title: string, child: string) {
  await focusLastBlock(page, info);
  const lastText = await page.locator(".bn-editor .bn-block-content").last().innerText();
  if (lastText.trim() !== "") await page.keyboard.press("Enter");
  await page.keyboard.type("/toggle");
  const item = page.locator(".bn-suggestion-menu-item", { hasText: "Toggle List" }).first();
  await expect(item).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type(title);
  const frame = page.locator(".bn-toggle-frame", { hasText: title }).first();
  const button = frame.locator("> .bn-toggle-button");
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await press(button, info); // open: the empty toggle shows an "add block" button
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await press(frame.locator("> .bn-toggle-add-block-button"), info);
  await page.keyboard.type(child);
  await expect(frame.getByText(child)).toBeVisible();
  return { frame, button };
}

/** Replaces the whole document with one paragraph `text` (through the editor API, so it syncs like an edit). */
export async function setSingleParagraph(page: Page, text: string) {
  await page.evaluate((t) => {
    const ed = window.__editor!.editor;
    ed.replaceBlocks(ed.document, [{ type: "paragraph", content: t }]);
  }, text);
  await expect(page.locator(".bn-editor .bn-inline-content").first()).toHaveText(text);
}

/**
 * Selects characters [start, end) of the first text node in `inline` through the DOM Selection API, which is what
 * the native selection handles of a touch device change; ProseMirror picks it up from `selectionchange`.
 */
export async function selectTextRange(inline: Locator, start: number, end: number) {
  await inline.evaluate(
    (el, [s, e]) => {
      const node = el.firstChild!;
      const range = document.createRange();
      range.setStart(node, s!);
      range.setEnd(node, e!);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
    },
    [start, end],
  );
}

/**
 * Simulates the on-screen keyboard opening: the viewport loses 300 px of height, as with
 * `interactive-widget=resizes-content`. BlockNote 0.57.1 `useVirtualKeyboard` treats a visual viewport more than
 * 150 px shorter than the tallest seen (same width) as an open keyboard.
 */
export async function simulateKeyboardOpen(page: Page) {
  const vp = page.viewportSize()!;
  await page.setViewportSize({ width: vp.width, height: vp.height - 300 });
}

/** Position (relative to `inline`) of the caret before character `offset` of its first text node. */
export async function caretPoint(inline: Locator, offset: number) {
  return inline.evaluate((el, o) => {
    const range = document.createRange();
    range.setStart(el.firstChild!, o);
    range.collapse(true);
    const r = range.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return { x: r.left - box.left, y: r.top + r.height / 2 - box.top };
  }, offset);
}
