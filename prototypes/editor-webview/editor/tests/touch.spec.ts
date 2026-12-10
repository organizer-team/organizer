// Touch interactions on the two iPhone profiles: webkit-iphone (the iOS WebView engine, maxTouchPoints 5 through
// tests/fixtures.ts) and iphone-15-chromium (same profile on Chromium, to tell engine issues from profile issues).
// Every step uses real touch events (locator.tap), never click. What touch emulation cannot show (native selection
// handles, long-press, the real keyboard, UIKit) stays on MANUAL-CHECKLIST.md.
import type { TestInfo } from "@playwright/test";
import { FRAGMENT } from "@ew/shared";
import { startCollabServer } from "../../server/src/collab";
import { expect, test } from "./fixtures";
import { caretPoint, openEditor, selectTextRange, setSingleParagraph, simulateKeyboardOpen, uniqueDoc } from "./helpers";

const TOUCH_PROJECTS = ["webkit-iphone", "iphone-15-chromium"];
const onlyIphoneProfiles = (info: TestInfo) =>
  test.skip(
    !TOUCH_PROJECTS.includes(info.project.name),
    "touch tests run on the iPhone profiles (WebKit and Chromium); desktop projects have no touch, pixel-7 is not the iOS target",
  );

test("touch: select text, BlockNote's mobile formatting toolbar appears, tap Bold makes it bold (DOM, editor, server)", async ({ page }, info) => {
  onlyIphoneProfiles(info);
  const collab = await startCollabServer({ port: 0, host: "127.0.0.1" });
  try {
    const doc = uniqueDoc(info, "touch-bold");
    await openEditor(page, { doc, token: "editor:alice", server: `ws://127.0.0.1:${collab.port}` });
    await setSingleParagraph(page, "Hello brave world");
    const inline = page.locator(".bn-editor .bn-inline-content").first();
    await inline.tap(); // focus by touch
    await selectTextRange(inline, 6, 11); // "brave", as the native selection handles would select it
    await simulateKeyboardOpen(page); // with the keyboard up, BlockNote's touch path shows the mobile toolbar
    const toolbar = page.locator(".bn-mobile-formatting-toolbar");
    await expect(toolbar).toBeVisible();
    const bold = toolbar.getByRole("button", { name: "Bold" });
    await bold.tap();

    await expect(inline.locator("strong")).toHaveText("brave");
    await expect(bold).toHaveAttribute("data-selected", "true");
    const content = await page.evaluate(() => JSON.parse(JSON.stringify(window.__editor!.editor.document[0]!.content)));
    expect(content).toEqual([
      { type: "text", text: "Hello ", styles: {} },
      { type: "text", text: "brave", styles: { bold: true } },
      { type: "text", text: " world", styles: {} },
    ]);
    // The server's Y.Doc holds the bold mark on exactly that text.
    await expect
      .poll(() => collab.server.hocuspocus.documents.get(doc)?.getXmlFragment(FRAGMENT).toString() ?? "")
      .toContain("<bold>brave</bold>");
  } finally {
    await collab.stop();
  }
});

test("touch: side menu by tap: '+' adds a block below and opens the block menu; the drag handle opens its menu and Delete works", async ({ page }, info) => {
  onlyIphoneProfiles(info);
  await openEditor(page, { doc: uniqueDoc(info, "touch-side"), token: "editor:alice" });
  await setSingleParagraph(page, "First block");
  const inline = page.locator(".bn-editor .bn-inline-content").first();
  await inline.tap();
  const sideMenu = page.locator(".bn-side-menu");
  await expect(sideMenu).toBeVisible();
  // Inside the viewport, else a finger cannot reach it (it was at x = -32 before the style.css fix).
  const box = (await sideMenu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);

  await sideMenu.getByRole("button", { name: "Add block" }).tap();
  await expect(page.locator(".bn-suggestion-menu")).toBeVisible();
  const types = () => page.evaluate(() => window.__editor!.editor.document.map((b: { type: string }) => b.type));
  expect(await types()).toEqual(["paragraph", "paragraph"]);
  await page.locator(".bn-suggestion-menu-item", { hasText: "Heading 2" }).first().tap();
  await expect.poll(types).toEqual(["paragraph", "heading"]);
  await page.keyboard.type("Second block");
  const blocks: any[] = await page.evaluate(() => JSON.parse(JSON.stringify(window.__editor!.editor.document)));
  expect(blocks[1].props.level).toBe(2);
  expect(blocks[1].content[0].text).toBe("Second block");

  // Drag handle: a tap opens the block menu; Delete removes the block.
  await page.locator(".bn-editor .bn-inline-content", { hasText: "First block" }).tap();
  await sideMenu.getByRole("button", { name: "Open block menu" }).tap();
  const menu = page.locator(".bn-drag-handle-menu");
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Delete" }).tap();
  await expect.poll(types).toEqual(["heading"]);
  await expect(page.locator(".bn-editor")).not.toContainText("First block");
});

test("touch: a tap inside existing text focuses the editor and puts the caret at the tapped character", async ({ page }, info) => {
  onlyIphoneProfiles(info);
  await openEditor(page, { doc: uniqueDoc(info, "touch-caret"), token: "editor:alice" });
  await setSingleParagraph(page, "Hello brave world");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await page.evaluate(() => window.__editor!.editor.isFocused())).toBe(false);
  const inline = page.locator(".bn-editor .bn-inline-content").first();
  await inline.tap({ position: await caretPoint(inline, 6) }); // just before "brave"
  expect(await page.evaluate(() => window.__editor!.editor.isFocused())).toBe(true);
  const sel = await page.evaluate(() => {
    const s = window.getSelection()!;
    return { collapsed: s.isCollapsed, offset: s.anchorOffset };
  });
  expect(sel).toEqual({ collapsed: true, offset: 6 });
  await page.keyboard.type("X");
  await expect(inline).toHaveText("Hello Xbrave world");
});
