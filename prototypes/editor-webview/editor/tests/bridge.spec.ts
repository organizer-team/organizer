// Plays the native side: mocks window.ReactNativeWebView before the page loads (as react-native-webview does),
// captures what the editor posts, and injects messages the way the app does (window.__editorBridge.receive(json)).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { PROTOCOL_VERSION, parseEditorToNative, type EditorToNative, type InitMessage } from "@ew/shared";
import { startCollabServer } from "../../server/src/collab";
import { baseUrl, focusLastBlock, uniqueDoc } from "./helpers";

declare global {
  interface Window {
    __native: string[];
  }
}

async function openAsNative(page: Page) {
  await page.addInitScript(() => {
    window.__native = [];
    window.ReactNativeWebView = { postMessage: (data: string) => void window.__native.push(data) };
  });
  await page.goto(`${baseUrl()}/`);
}

/** Messages received by the "native" side, each validated with the shared validator. */
async function received(page: Page): Promise<EditorToNative[]> {
  const raw = await page.evaluate(() => window.__native);
  return raw.map((s) => {
    const r = parseEditorToNative(s);
    if (!r.ok) throw new Error(`invalid message from editor: ${r.error}: ${s}`);
    return r.message;
  });
}

const inject = (page: Page, message: unknown) =>
  page.evaluate((json) => window.__editorBridge!.receive(json), typeof message === "string" ? message : JSON.stringify(message));

test("bridge: ready -> init -> connected, height, focus, theme, invalid message errors, connection lost", async ({ page }, info) => {
  const server = await startCollabServer({ port: 0, host: "127.0.0.1" });
  let stopped = false;
  try {
    await openAsNative(page);
    await expect.poll(async () => (await received(page)).map((m) => m.type)).toContain("ready");
    await expect(page.getByTestId("waiting")).toBeVisible();
    expect((await received(page))[0]).toEqual({ v: PROTOCOL_VERSION, type: "ready" });

    // Invalid messages: each yields an error message, nothing else happens.
    await inject(page, "not json");
    await inject(page, { v: 2, type: "init" });
    await inject(page, { v: 1, type: "init", docId: "x" });
    await inject(page, { v: 1, type: "launchMissiles" });
    await expect
      .poll(async () => (await received(page)).filter((m) => m.type === "error" && m.code === "invalid-message").length)
      .toBe(4);
    await expect(page.getByTestId("waiting")).toBeVisible();

    const init: InitMessage = {
      v: PROTOCOL_VERSION,
      type: "init",
      token: "editor:native",
      docId: uniqueDoc(info, "bridge"),
      serverUrl: `ws://127.0.0.1:${server.port}`,
      theme: "light",
      readOnly: false,
    };
    await inject(page, init);
    await expect
      .poll(async () => (await received(page)).filter((m) => m.type === "connection").map((m) => (m as any).status))
      .toContain("connected");
    await expect(page.locator(".bn-editor")).toBeVisible();

    // Height messages follow content growth.
    const heights = async () => (await received(page)).filter((m) => m.type === "height").map((m) => (m as any).height as number);
    const h0 = Math.max(...(await heights()));
    expect(h0).toBeGreaterThan(0);
    await focusLastBlock(page, info);
    for (let i = 0; i < 8; i++) await page.keyboard.press("Enter");
    await expect.poll(async () => Math.max(...(await heights()))).toBeGreaterThan(h0);

    // Focus reported.
    await expect.poll(async () => (await received(page)).some((m) => m.type === "focus" && m.focused)).toBe(true);

    // Theme switch from native.
    await inject(page, { v: 1, type: "setTheme", theme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator(".bn-container")).toHaveAttribute("data-color-scheme", "dark");

    // Read-only switch from native.
    await inject(page, { v: 1, type: "setReadOnly", readOnly: true });
    await expect(page.locator(".bn-editor")).toHaveAttribute("contenteditable", "false");

    // Server goes away -> connection lost is reported.
    await server.stop();
    stopped = true;
    await expect
      .poll(async () => {
        const s = (await received(page)).filter((m) => m.type === "connection").map((m) => (m as any).status);
        return s.slice(s.indexOf("connected") + 1);
      })
      .toContain("disconnected");
  } finally {
    if (!stopped) await server.stop();
  }
});

test("bridge: a rejected token is reported as auth-failed", async ({ page }, info) => {
  await openAsNative(page);
  await expect.poll(async () => (await received(page)).map((m) => m.type)).toContain("ready");
  await inject(page, {
    v: 1,
    type: "init",
    token: "intruder",
    docId: uniqueDoc(info, "auth"),
    serverUrl: process.env.EW_WS_URL!,
    theme: "light",
    readOnly: false,
  });
  await expect.poll(async () => (await received(page)).some((m) => m.type === "error" && m.code === "auth-failed")).toBe(true);
});

test("bridge: messages posted by another window (cross-origin iframe) are ignored", async ({ page }, info) => {
  await openAsNative(page);
  await expect.poll(async () => (await received(page)).map((m) => m.type)).toContain("ready");
  const init = {
    v: 1,
    type: "init",
    token: "editor:intruder",
    docId: uniqueDoc(info, "xorigin"),
    serverUrl: process.env.EW_WS_URL!,
    theme: "dark",
    readOnly: false,
  };
  // A sandboxed srcdoc iframe has an opaque origin and is a different window: it posts init to its parent.
  await page.evaluate((json) => {
    const f = document.createElement("iframe");
    f.setAttribute("sandbox", "allow-scripts");
    f.srcdoc = `<script>parent.postMessage(${JSON.stringify(json)}, "*");<\/script>`;
    document.body.appendChild(f);
  }, JSON.stringify(init));
  await page.waitForTimeout(1000);
  await expect(page.getByTestId("waiting")).toBeVisible();
  const types = (await received(page)).map((m) => m.type);
  expect(types).not.toContain("connection");
  expect(types).not.toContain("error");
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", "dark");

  // Positive control: the same message dispatched inside the page (as react-native-webview does) is accepted.
  await page.evaluate((json) => window.dispatchEvent(new MessageEvent("message", { data: json })), JSON.stringify(init));
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});
