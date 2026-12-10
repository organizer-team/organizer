import { ensureLocalStorage } from "./storage";
import { createRoot } from "react-dom/client";
import { PROTOCOL_VERSION, parseNativeToEditor, type InitMessage } from "@ew/shared";
import { hasNativeHost } from "./bridge";
import { App } from "./App";
import "./style.css";

const storage = ensureLocalStorage();

/**
 * Standalone (browser, no native host): init from URL query parameters
 * `?doc=<id>&token=<token>&server=<ws url>&theme=light|dark&readOnly=1&user=<name>`.
 * Without `doc`, the editor waits for an init message (window.__editorBridge.receive) like in the app.
 */
function initFromQuery(): InitMessage | null {
  const q = new URLSearchParams(window.location.search);
  const docId = q.get("doc");
  if (!docId || hasNativeHost()) return null;
  const host = window.location.hostname || "127.0.0.1";
  const candidate = {
    v: PROTOCOL_VERSION,
    type: "init",
    docId,
    token: q.get("token") ?? `editor:${q.get("user") ?? "browser"}`,
    serverUrl: q.get("server") ?? `ws://${host}:1234`,
    theme: q.get("theme") === "dark" ? "dark" : "light",
    readOnly: q.get("readOnly") === "1" || q.get("readOnly") === "true",
    userName: q.get("user") ?? undefined,
  };
  const parsed = parseNativeToEditor(candidate);
  if (!parsed.ok || parsed.message.type !== "init") {
    console.error("invalid query parameters:", parsed.ok ? "not init" : parsed.error);
    return null;
  }
  return parsed.message;
}

document.documentElement.dataset.storage = storage;
createRoot(document.getElementById("root")!).render(<App initial={initFromQuery()} />);
