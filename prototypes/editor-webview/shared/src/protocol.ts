/**
 * Bridge protocol between the native app (React Native WebView host) and the editor page.
 * Every message is a JSON object `{ v: PROTOCOL_VERSION, type, ... }`.
 * Incoming messages are validated at runtime on both sides; a message with another
 * version or an unknown shape is rejected (the editor answers with an `error` message).
 */
export const PROTOCOL_VERSION = 1 as const;

export type Theme = "light" | "dark";
export type ConnectionStatus = "connecting" | "connected" | "disconnected";

// ---- native -> editor ----

export interface InitMessage {
  v: typeof PROTOCOL_VERSION;
  type: "init";
  token: string;
  docId: string;
  serverUrl: string;
  theme: Theme;
  readOnly: boolean;
  /** Display name for the collaboration cursor (optional). */
  userName?: string;
}
export interface SetThemeMessage {
  v: typeof PROTOCOL_VERSION;
  type: "setTheme";
  theme: Theme;
}
export interface SetReadOnlyMessage {
  v: typeof PROTOCOL_VERSION;
  type: "setReadOnly";
  readOnly: boolean;
}
export type NativeToEditor = InitMessage | SetThemeMessage | SetReadOnlyMessage;

// ---- editor -> native ----

export interface ReadyMessage {
  v: typeof PROTOCOL_VERSION;
  type: "ready";
}
export interface HeightMessage {
  v: typeof PROTOCOL_VERSION;
  type: "height";
  height: number;
}
export interface FocusMessage {
  v: typeof PROTOCOL_VERSION;
  type: "focus";
  focused: boolean;
}
export interface ConnectionMessage {
  v: typeof PROTOCOL_VERSION;
  type: "connection";
  status: ConnectionStatus;
}
export interface ErrorMessage {
  v: typeof PROTOCOL_VERSION;
  type: "error";
  code: "invalid-message" | "auth-failed" | "not-initialized" | "internal";
  message: string;
}
export type EditorToNative = ReadyMessage | HeightMessage | FocusMessage | ConnectionMessage | ErrorMessage;

// ---- runtime validation ----

export type ParseResult<T> = { ok: true; message: T } | { ok: false; error: string };

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const isStr = (x: unknown): x is string => typeof x === "string";
const isNonEmpty = (x: unknown): x is string => isStr(x) && x.length > 0;
const isBool = (x: unknown): x is boolean => typeof x === "boolean";
const isTheme = (x: unknown): x is Theme => x === "light" || x === "dark";
const isStatus = (x: unknown): x is ConnectionStatus =>
  x === "connecting" || x === "connected" || x === "disconnected";
const ERROR_CODES = ["invalid-message", "auth-failed", "not-initialized", "internal"] as const;

function decode(raw: unknown): ParseResult<Obj> {
  let value = raw;
  if (isStr(raw)) {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, error: "not JSON" };
    }
  }
  if (!isObj(value)) return { ok: false, error: "not an object" };
  if (value.v !== PROTOCOL_VERSION) return { ok: false, error: `unsupported protocol version ${String(value.v)}` };
  if (!isStr(value.type)) return { ok: false, error: "missing type" };
  return { ok: true, message: value };
}

/** Validates a message received by the editor (string or object). */
export function parseNativeToEditor(raw: unknown): ParseResult<NativeToEditor> {
  const d = decode(raw);
  if (!d.ok) return d;
  const m = d.message;
  switch (m.type) {
    case "init":
      if (!isNonEmpty(m.token)) return { ok: false, error: "init.token must be a non-empty string" };
      if (!isNonEmpty(m.docId)) return { ok: false, error: "init.docId must be a non-empty string" };
      if (!isStr(m.serverUrl) || !/^wss?:\/\//.test(m.serverUrl))
        return { ok: false, error: "init.serverUrl must be a ws:// or wss:// URL" };
      if (!isTheme(m.theme)) return { ok: false, error: "init.theme must be light or dark" };
      if (!isBool(m.readOnly)) return { ok: false, error: "init.readOnly must be a boolean" };
      if (m.userName !== undefined && !isStr(m.userName)) return { ok: false, error: "init.userName must be a string" };
      return { ok: true, message: m as unknown as InitMessage };
    case "setTheme":
      if (!isTheme(m.theme)) return { ok: false, error: "setTheme.theme must be light or dark" };
      return { ok: true, message: m as unknown as SetThemeMessage };
    case "setReadOnly":
      if (!isBool(m.readOnly)) return { ok: false, error: "setReadOnly.readOnly must be a boolean" };
      return { ok: true, message: m as unknown as SetReadOnlyMessage };
    default:
      return { ok: false, error: `unknown type ${m.type}` };
  }
}

/** Validates a message received by the native side (string or object). */
export function parseEditorToNative(raw: unknown): ParseResult<EditorToNative> {
  const d = decode(raw);
  if (!d.ok) return d;
  const m = d.message;
  switch (m.type) {
    case "ready":
      return { ok: true, message: m as unknown as ReadyMessage };
    case "height":
      if (typeof m.height !== "number" || !Number.isFinite(m.height) || m.height < 0)
        return { ok: false, error: "height.height must be a non-negative number" };
      return { ok: true, message: m as unknown as HeightMessage };
    case "focus":
      if (!isBool(m.focused)) return { ok: false, error: "focus.focused must be a boolean" };
      return { ok: true, message: m as unknown as FocusMessage };
    case "connection":
      if (!isStatus(m.status)) return { ok: false, error: "connection.status is invalid" };
      return { ok: true, message: m as unknown as ConnectionMessage };
    case "error":
      if (!(ERROR_CODES as readonly unknown[]).includes(m.code) || !isStr(m.message))
        return { ok: false, error: "error.code/message invalid" };
      return { ok: true, message: m as unknown as ErrorMessage };
    default:
      return { ok: false, error: `unknown type ${m.type}` };
  }
}

/** Fake token format used by the prototype server: `editor:<name>` or `viewer:<name>`. */
export function parseFakeToken(token: string): { role: "editor" | "viewer"; name: string } | null {
  const m = /^(editor|viewer):([A-Za-z0-9_-]{1,40})$/.exec(token);
  return m ? { role: m[1] as "editor" | "viewer", name: m[2]! } : null;
}
