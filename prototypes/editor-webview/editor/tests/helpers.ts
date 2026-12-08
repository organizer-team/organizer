import { expect, type Browser, type BrowserContext, type Locator, type Page, type TestInfo } from "@playwright/test";
// window.__editorOutbox / __editor / __editorBridge are declared in src/ (same tsconfig).

export const baseUrl = () => process.env.EW_BASE_URL!;
export const wsUrl = () => process.env.EW_WS_URL!;

let counter = 0;
export const uniqueDoc = (info: TestInfo, tag: string) =>
  `${tag}-${info.project.name}-${info.workerIndex}-${Date.now()}-${counter++}`;

export const isTouch = (info: TestInfo) => Boolean(info.project.use.hasTouch);

/** A second, independent browser context with the same device settings as the project. */
export async function newProjectContext(browser: Browser, info: TestInfo): Promise<BrowserContext> {
  const u = info.project.use;
  return browser.newContext({
    viewport: u.viewport,
    userAgent: u.userAgent,
    deviceScaleFactor: u.deviceScaleFactor,
    isMobile: u.isMobile,
    hasTouch: u.hasTouch,
  });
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
export async function press(locator: Locator, info: TestInfo) {
  if (isTouch(info)) await locator.tap();
  else await locator.click();
}

/** Puts the caret at the end of the last block, by tap or click. */
export async function focusLastBlock(page: Page, info: TestInfo) {
  const last = page.locator(".bn-editor .bn-block-content").last();
  await press(last, info);
  await page.keyboard.press("End");
}

export const docText = (page: Page) => page.locator(".bn-editor").innerText();

/** Creates a toggle list item through the slash menu, titled `title`, with one child `child`. */
export async function createToggleWithChild(page: Page, info: TestInfo, title: string, child: string) {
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
