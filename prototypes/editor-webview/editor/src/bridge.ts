// Transport for the bridge protocol (see @ew/shared). Works in three hosts:
// - React Native WebView: outgoing via window.ReactNativeWebView.postMessage(string);
//   incoming via injectJavaScript("window.__editorBridge.receive(...)") or the `message` event.
// - Plain browser (website / tests): outgoing messages are also kept in window.__editorOutbox and
//   dispatched as a `editor-bridge` CustomEvent; incoming via window.__editorBridge.receive(msg).
import {
  PROTOCOL_VERSION,
  parseNativeToEditor,
  type EditorToNative,
  type NativeToEditor,
} from "@ew/shared";

type Outgoing = EditorToNative extends infer M ? (M extends { v: number } ? Omit<M, "v"> : never) : never;

declare global {
  interface Window {
    ReactNativeWebView?: { postMessage(data: string): void };
    __editorBridge?: { receive(raw: unknown): void };
    __editorOutbox?: EditorToNative[];
  }
}

export const hasNativeHost = () => typeof window.ReactNativeWebView?.postMessage === "function";

export function send(message: Outgoing): void {
  const full = { v: PROTOCOL_VERSION, ...message } as EditorToNative;
  (window.__editorOutbox ??= []).push(full);
  window.dispatchEvent(new CustomEvent("editor-bridge", { detail: full }));
  if (hasNativeHost()) window.ReactNativeWebView!.postMessage(JSON.stringify(full));
}

export function listen(handler: (m: NativeToEditor) => void): void {
  const receive = (raw: unknown) => {
    const parsed = parseNativeToEditor(raw);
    if (!parsed.ok) {
      send({ type: "error", code: "invalid-message", message: parsed.error });
      return;
    }
    try {
      handler(parsed.message);
    } catch (e) {
      send({ type: "error", code: "internal", message: String(e) });
    }
  };
  window.__editorBridge = { receive };
  // react-native-webview's webViewRef.postMessage() fires `message` on window (iOS) / document (Android),
  // dispatched from inside the page, so `source` is null. Events posted by other windows (iframes, openers,
  // any origin) carry their window as `source` and are ignored: they must never re-init the session.
  const onMessage = (e: Event) => {
    const ev = e as MessageEvent;
    if (ev.source !== null && ev.source !== window) return;
    const data = ev.data;
    if (typeof data === "string" && data.includes('"v"')) receive(data);
  };
  window.addEventListener("message", onMessage);
  document.addEventListener("message", onMessage);
}
