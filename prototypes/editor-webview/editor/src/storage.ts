// BlockNote stores the open/closed state of toggles in window.localStorage (key `toggle-<blockId>`).
// In a WebView loaded from an HTML string (opaque origin) or with storage disabled, touching
// localStorage throws a SecurityError and toggles would break. Replace it with an in-memory store then.
export function ensureLocalStorage(): "native" | "memory" {
  try {
    const k = "__ew_probe__";
    window.localStorage.setItem(k, "1");
    window.localStorage.removeItem(k);
    return "native";
  } catch {
    const data = new Map<string, string>();
    const memory: Storage = {
      get length() {
        return data.size;
      },
      clear: () => data.clear(),
      getItem: (key) => data.get(key) ?? null,
      key: (i) => [...data.keys()][i] ?? null,
      removeItem: (key) => void data.delete(key),
      setItem: (key, value) => void data.set(key, String(value)),
    };
    Object.defineProperty(window, "localStorage", { configurable: true, value: memory });
    return "memory";
  }
}
