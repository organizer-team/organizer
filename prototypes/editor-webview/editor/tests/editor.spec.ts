import { expect, test } from "./fixtures";
import { FRAGMENT } from "@ew/shared";
import { startCollabServer } from "../../server/src/collab";
import {
  configuredTouchPoints,
  createToggleWithChild,
  docText,
  focusLastBlock,
  newProjectContext,
  openEditor,
  press,
  selectTextRange,
  setSingleParagraph,
  simulateKeyboardOpen,
  uniqueDoc,
} from "./helpers";

test("editor loads from the built bundle and connects", async ({ page }, info) => {
  await openEditor(page, { doc: uniqueDoc(info, "load"), token: "editor:alice" });
  await expect(page.locator(".bn-editor")).toHaveAttribute("contenteditable", "true");
});

test("engine and device: engine, viewport, user agent and touch match the project config; BlockNote takes the matching (touch or desktop) toolbar path", async ({ page, browserName }, info) => {
  const u = info.project.use;
  // The engine the project config asks for (explicit browserName, else the device profile's default).
  const configured = u.browserName ?? u.defaultBrowserType;
  expect(["chromium", "webkit"]).toContain(configured);
  expect(browserName).toBe(configured);
  expect(page.context().browser()!.browserType().name()).toBe(configured);
  expect(configured).toBe(info.project.name.startsWith("webkit-") ? "webkit" : "chromium"); // names do not lie

  await openEditor(page, { doc: uniqueDoc(info, "engine"), token: "editor:alice" });
  const env = await page.evaluate(() => ({
    width: window.innerWidth,
    dpr: window.devicePixelRatio,
    touchEvents: "ontouchstart" in window,
    maxTouchPoints: navigator.maxTouchPoints,
    coarse: matchMedia("(pointer: coarse)").matches,
    ua: navigator.userAgent,
    gestureEvent: "GestureEvent" in window,
  }));
  // What the page sees equals what the project configures.
  expect(env.width).toBe(u.viewport!.width);
  expect(env.dpr).toBe(u.deviceScaleFactor);
  expect(env.ua).toBe(u.userAgent);
  const touch = Boolean(u.hasTouch);
  expect(env.coarse).toBe(touch);
  // Each engine emulates touch differently: WebKit exposes touch events (ontouchstart), Chromium does not, but
  // sets maxTouchPoints. WebKit leaves maxTouchPoints at 0; webkit-iphone configures 5 (tests/fixtures.ts).
  if (browserName === "webkit") expect(env.touchEvents).toBe(touch);
  const touchPoints = configuredTouchPoints(info);
  if (touchPoints !== undefined) expect(env.maxTouchPoints).toBe(touchPoints);
  else expect(env.maxTouchPoints > 0).toBe(touch);
  if (!touch) expect(env.touchEvents).toBe(false);
  // GestureEvent exists only in WebKit: an in-page engine check (the device profiles spoof the user agent).
  expect(env.gestureEvent).toBe(browserName === "webkit");

  // BlockNote 0.57.1 isTouchDevice() = maxTouchPoints > 0 && (pointer: coarse). Its FormattingToolbarController
  // renders MobileFormattingToolbarController (a `.bn-mobile-formatting-toolbar` portal on <body>) only when
  // isTouchDevice() is true AND the on-screen keyboard is open; otherwise the desktop floating toolbar.
  // So: select text, "open the keyboard", and check which toolbar BlockNote rendered.
  await setSingleParagraph(page, "Hello brave world");
  const inline = page.locator(".bn-editor .bn-inline-content").first();
  await press(inline, info);
  await selectTextRange(inline, 6, 11);
  await expect(page.locator(".bn-formatting-toolbar")).toBeVisible();
  await simulateKeyboardOpen(page);
  const mobileToolbar = page.locator(".bn-mobile-formatting-toolbar");
  if (touch) {
    await expect(mobileToolbar.locator(".bn-formatting-toolbar")).toBeVisible();
    await expect(page.locator(".bn-formatting-toolbar")).toHaveCount(1); // the desktop one is gone
  } else {
    await expect(page.locator(".bn-formatting-toolbar")).toBeVisible();
    await expect(mobileToolbar).toHaveCount(0);
  }
  info.annotations.push({ type: "engine", description: `${browserName} ${page.context().browser()!.version()}: ${env.ua}` });
});

test("localStorage throws (opaque origin): in-memory fallback is used and toggles still open and close", async ({ page }, info) => {
  // Simulates a WebView loaded from an HTML string: every access to window.localStorage and every
  // Storage.prototype method throws a SecurityError, as in an opaque origin. Counts the attempts.
  await page.addInitScript(() => {
    const w = window as any;
    w.__lsAttempts = 0;
    const deny = () => {
      w.__lsAttempts++;
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    for (const m of ["getItem", "setItem", "removeItem", "clear", "key"] as const) {
      Object.defineProperty(Storage.prototype, m, { configurable: true, value: deny });
    }
    Object.defineProperty(window, "localStorage", { configurable: true, get: deny });
  });
  await openEditor(page, { doc: uniqueDoc(info, "nostorage"), token: "editor:alice" });
  await expect(page.locator(".bn-editor")).toHaveAttribute("contenteditable", "true");
  // The editor detected the failure and installed its in-memory store.
  await expect(page.locator("html")).toHaveAttribute("data-storage", "memory");
  const state = await page.evaluate(() => {
    const d = Object.getOwnPropertyDescriptor(window, "localStorage")!;
    return {
      attempts: (window as any).__lsAttempts as number,
      isDataProperty: "value" in d,
      isStorage: d.value instanceof Storage,
    };
  });
  expect(state.attempts).toBeGreaterThan(0); // the real store was tried and refused
  expect(state.isDataProperty).toBe(true); // replaced by storage.ts (value, not the throwing getter)
  expect(state.isStorage).toBe(false); // a plain object, not a real Storage

  const { frame, button } = await createToggleWithChild(page, info, "Toggle title", "Hidden child");
  const child = frame.getByText("Hidden child");
  // BlockNote 0.57.1 stores the open state as localStorage `toggle-<block id>` = "true" / "false".
  const toggleId: string = await page.evaluate(
    () => window.__editor!.editor.document.find((b: { type: string }) => b.type === "toggleListItem")!.id,
  );
  const stored = () => page.evaluate((id) => window.localStorage.getItem(`toggle-${id}`), toggleId);
  await expect.poll(stored).toBe("true"); // opened by createToggleWithChild
  await press(button, info); // close
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(child).toBeHidden();
  await expect.poll(stored).toBe("false");
  await press(button, info); // open again
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(child).toBeVisible();
  await expect.poll(stored).toBe("true");

  // BlockNote kept the open state in the in-memory store, and the real store was never reached afterwards.
  const after = await page.evaluate(() => {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) keys.push(window.localStorage.key(i)!);
    return { attempts: (window as any).__lsAttempts as number, keys };
  });
  expect(after.attempts).toBe(state.attempts);
  expect(after.keys.some((k) => k.startsWith("toggle-"))).toBe(true);
});

test("toggle block: created via slash menu, opened and closed by tap/click", async ({ page }, info) => {
  await openEditor(page, { doc: uniqueDoc(info, "toggle"), token: "editor:alice" });
  const { frame, button } = await createToggleWithChild(page, info, "Toggle title", "Hidden child");
  const child = frame.getByText("Hidden child");
  await press(button, info); // close
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await expect(child).toBeHidden();
  await press(button, info); // open again
  await expect(button).toHaveAttribute("aria-expanded", "true");
  await expect(child).toBeVisible();
  const blocks: any[] = await page.evaluate(() => JSON.parse(JSON.stringify(window.__editor!.editor.document)));
  const toggle = blocks.find((b: any) => b.type === "toggleListItem");
  expect(toggle.content[0].text).toBe("Toggle title");
  expect(toggle.children[0].content[0].text).toBe("Hidden child");
});

test("two contexts co-edit through Hocuspocus in both directions, including a toggle", async ({ page, browser }, info) => {
  const doc = uniqueDoc(info, "coedit");
  const ctxB = await newProjectContext(browser, info);
  const pageB = await ctxB.newPage();
  try {
    await openEditor(page, { doc, token: "editor:alice" });
    await openEditor(pageB, { doc, token: "editor:bob" });

    // A -> B
    await focusLastBlock(page, info);
    await page.keyboard.type("Hello from A");
    await expect(pageB.locator(".bn-editor")).toContainText("Hello from A");

    // B -> A, with a toggle that has a child
    await createToggleWithChild(pageB, info, "Toggle by B", "Child by B");
    const frameA = page.locator(".bn-toggle-frame", { hasText: "Toggle by B" }).first();
    await expect(frameA).toBeVisible();
    // Open state is local (not in the Y.Doc): open it on A by tap/click, then see the child.
    const buttonA = frameA.locator("> .bn-toggle-button");
    if ((await buttonA.getAttribute("aria-expanded")) !== "true") await press(buttonA, info);
    await expect(frameA.getByText("Child by B")).toBeVisible();

    // A edits inside B's toggle child -> B
    await press(frameA.getByText("Child by B"), info);
    await page.keyboard.press("End");
    await page.keyboard.type(" + A");
    await expect(pageB.locator(".bn-editor")).toContainText("Child by B + A");

    // Both documents converge to the same blocks.
    const docA = await page.evaluate(() => JSON.stringify(window.__editor!.editor.document));
    await expect.poll(() => pageB.evaluate(() => JSON.stringify(window.__editor!.editor.document))).toBe(docA);
  } finally {
    await ctxB.close();
  }
});

test("viewer: cannot edit (UI and server), receives updates live", async ({ page, browser }, info) => {
  const doc = uniqueDoc(info, "viewer");
  const ctxV = await newProjectContext(browser, info);
  const viewer = await ctxV.newPage();
  try {
    await openEditor(page, { doc, token: "editor:alice" });
    await focusLastBlock(page, info);
    await page.keyboard.type("Initial text");
    await openEditor(viewer, { doc, token: "viewer:victor", readOnly: true });
    await expect(viewer.locator(".bn-editor")).toContainText("Initial text");
    await expect(viewer.locator(".bn-editor")).toHaveAttribute("contenteditable", "false");

    // Typing in the viewer changes nothing.
    const before = await docText(viewer);
    await press(viewer.getByText("Initial text"), info);
    await viewer.keyboard.type("XYZ");
    await viewer.keyboard.press("Enter");
    expect(await docText(viewer)).toBe(before);

    // A programmatic local change in the viewer (editable forced on) is held locally but dropped by the
    // server (connectionConfig.readOnly): it never reaches other clients.
    await viewer.evaluate(() => {
      const ed = window.__editor!.editor;
      ed.isEditable = true;
      ed.insertBlocks([{ type: "paragraph", content: "FORGED" }], ed.document[0]!, "after");
    });
    await expect(viewer.locator(".bn-editor")).toContainText("FORGED");

    // Live updates still arrive. Once the viewer has alice's later marker, the forged write had its chance.
    await focusLastBlock(page, info);
    await page.keyboard.type(" and live update");
    await expect(viewer.locator(".bn-editor")).toContainText("and live update");
    await expect(page.locator(".bn-editor")).not.toContainText("FORGED");

    // A fresh client loads the server state: no FORGED either.
    const ctxC = await newProjectContext(browser, info);
    try {
      const fresh = await ctxC.newPage();
      await openEditor(fresh, { doc, token: "editor:carol" });
      await expect(fresh.locator(".bn-editor")).toContainText("and live update");
      await expect(fresh.locator(".bn-editor")).not.toContainText("FORGED");
    } finally {
      await ctxC.close();
    }
  } finally {
    await ctxV.close();
  }
});

test("offline proxy: bundle opened from file:// makes no HTTP requests, only the websocket", async ({ page }, info) => {
  test.skip(Boolean(info.project.use.isMobile), "file:// check runs on the desktop projects (one per engine)");
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  const sockets: string[] = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  await page.context().route(/^https?:\/\//, (route) => route.abort());
  const q = new URLSearchParams({ doc: uniqueDoc(info, "file"), token: "editor:alice", server: process.env.EW_WS_URL! });
  await page.goto(`file://${process.env.EW_DIST_HTML}?${q}`);
  await page.waitForFunction(() =>
    window.__editorOutbox?.some((m) => m.type === "connection" && m.status === "connected"),
  );
  await focusLastBlock(page, info);
  await page.keyboard.type("works offline");
  await expect(page.locator(".bn-editor")).toContainText("works offline");
  const network = requests.filter((u) => !u.startsWith("file:") && !u.startsWith("data:") && !u.startsWith("blob:"));
  expect(network).toEqual([]);
  expect(sockets.length).toBeGreaterThan(0);
  expect(sockets.every((u) => u.startsWith(process.env.EW_WS_URL!))).toBe(true);
});

test("server document holds the text in FRAGMENT", async ({ page }, info) => {
  const collab = await startCollabServer({ port: 0, host: "127.0.0.1" });
  try {
    const doc = uniqueDoc(info, "fragment");
    await openEditor(page, { doc, token: "editor:alice", server: `ws://127.0.0.1:${collab.port}` });
    await focusLastBlock(page, info);
    await page.keyboard.type("stored in fragment");
    await expect
      .poll(() => {
        const ydoc = collab.server.hocuspocus.documents.get(doc);
        const fragment = ydoc?.getXmlFragment(FRAGMENT);
        return fragment && fragment.length > 0 ? fragment.toString() : "";
      })
      .toContain("stored in fragment");
  } finally {
    await collab.stop();
  }
});
