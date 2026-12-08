import { expect, test } from "@playwright/test";
import { FRAGMENT } from "@ew/shared";
import { startCollabServer } from "../../server/src/collab";
import {
  createToggleWithChild,
  docText,
  focusLastBlock,
  newProjectContext,
  openEditor,
  press,
  uniqueDoc,
} from "./helpers";

test("editor loads from the built bundle and connects", async ({ page }, info) => {
  await openEditor(page, { doc: uniqueDoc(info, "load"), token: "editor:alice" });
  await expect(page.locator(".bn-editor")).toHaveAttribute("contenteditable", "true");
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
  test.skip(info.project.name !== "desktop-chromium", "one project is enough for the file:// check");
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
