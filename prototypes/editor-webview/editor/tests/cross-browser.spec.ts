// Cross-engine co-editing: page A is the project's Chromium page, page B runs in a separately launched WebKit
// browser. Both open the same document on the Hocuspocus server started by global-setup.
// Runs once, in desktop-chromium only: the pair (Chromium, WebKit) is the same whichever side starts it, and the
// desktop profiles use click and keyboard, so touch differences do not mix into this check.
import { devices, webkit } from "@playwright/test";
import { expect, test } from "./fixtures";
import { createToggleWithChild, focusLastBlock, openEditor, press, uniqueDoc } from "./helpers";

test("cross-browser: Chromium and WebKit co-edit one document in both directions, including a toggle", async ({ page, browserName }, info) => {
  test.skip(info.project.name !== "desktop-chromium", "one run is enough: Chromium page + launched WebKit browser");
  expect(browserName).toBe("chromium");
  const wk = await webkit.launch();
  try {
    const { defaultBrowserType: _ignored, ...safari } = devices["Desktop Safari"];
    const ctxB = await wk.newContext(safari);
    const pageB = await ctxB.newPage();
    // pageB is driven by the settings of its own context (Desktop Safari: no touch), not by the project's.
    const modeB = { hasTouch: safari.hasTouch };
    // GestureEvent exists only in WebKit: proves the two pages run on different engines.
    expect(await pageB.evaluate(() => "GestureEvent" in window)).toBe(true);
    expect(await page.evaluate(() => "GestureEvent" in window)).toBe(false);

    const doc = uniqueDoc(info, "xbrowser");
    await openEditor(page, { doc, token: "editor:chromium" });
    await openEditor(pageB, { doc, token: "editor:webkit" });

    // Chromium -> WebKit
    await focusLastBlock(page, info);
    await page.keyboard.type("Hello from Chromium");
    await expect(pageB.locator(".bn-editor")).toContainText("Hello from Chromium");

    // WebKit -> Chromium, with a toggle that has a child
    await createToggleWithChild(pageB, modeB, "Toggle by WebKit", "Child by WebKit");
    const frameA = page.locator(".bn-toggle-frame", { hasText: "Toggle by WebKit" }).first();
    await expect(frameA).toBeVisible();
    const buttonA = frameA.locator("> .bn-toggle-button");
    if ((await buttonA.getAttribute("aria-expanded")) !== "true") await press(buttonA, info);
    await expect(frameA.getByText("Child by WebKit")).toBeVisible();

    // Chromium edits inside WebKit's toggle child -> WebKit
    await press(frameA.getByText("Child by WebKit"), info);
    await page.keyboard.press("End");
    await page.keyboard.type(" + Chromium");
    await expect(pageB.locator(".bn-editor")).toContainText("Child by WebKit + Chromium");

    // Chromium creates a top-level toggle -> WebKit sees it and its child. The last block is the child inside
    // WebKit's toggle, so first add a top-level paragraph (Enter, Shift+Tab unnests), else the new toggle nests.
    await focusLastBlock(page, info);
    await page.keyboard.press("Enter");
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.type("Between toggles");
    await expect(pageB.locator(".bn-editor")).toContainText("Between toggles");
    const between: any[] = await page.evaluate(() => JSON.parse(JSON.stringify(window.__editor!.editor.document)));
    expect(between.at(-1).content[0].text).toBe("Between toggles");
    await createToggleWithChild(page, info, "Toggle by Chromium", "Child by Chromium");
    const frameB = pageB.locator(".bn-toggle-frame", { hasText: "Toggle by Chromium" }).first();
    await expect(frameB).toBeVisible();
    const buttonB = frameB.locator("> .bn-toggle-button");
    if ((await buttonB.getAttribute("aria-expanded")) !== "true") await press(buttonB, modeB);
    await expect(frameB.getByText("Child by Chromium")).toBeVisible();

    // WebKit types plain text at the end -> Chromium
    await focusLastBlock(pageB, modeB);
    await pageB.keyboard.press("Enter");
    await pageB.keyboard.type("Last line from WebKit");
    await expect(page.locator(".bn-editor")).toContainText("Last line from WebKit");

    // Both documents converge to the same blocks.
    const docA = await page.evaluate(() => JSON.stringify(window.__editor!.editor.document));
    await expect.poll(() => pageB.evaluate(() => JSON.stringify(window.__editor!.editor.document))).toBe(docA);
    await ctxB.close();
  } finally {
    await wk.close();
  }
});
