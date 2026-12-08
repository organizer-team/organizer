import { useEffect, useRef, useState } from "react";
import type { InitMessage, Theme } from "@ew/shared";
import { listen, send } from "./bridge";
import { CollabEditor } from "./CollabEditor";

export function App({ initial }: { initial: InitMessage | null }) {
  const [init, setInit] = useState<InitMessage | null>(initial);
  const [theme, setTheme] = useState<Theme>(initial?.theme ?? "light");
  const [readOnly, setReadOnly] = useState<boolean>(initial?.readOnly ?? false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Bridge: register the receiver, then announce readiness exactly once.
  useEffect(() => {
    listen((m) => {
      switch (m.type) {
        case "init":
          setInit(m);
          setTheme(m.theme);
          setReadOnly(m.readOnly);
          break;
        case "setTheme":
          setTheme(m.theme);
          break;
        case "setReadOnly":
          setReadOnly(m.readOnly);
          break;
      }
    });
    send({ type: "ready" });
  }, []);

  // Content height (for hosts that size the WebView to its content), deduplicated.
  useEffect(() => {
    let last = -1;
    const report = () => {
      const h = Math.ceil(rootRef.current?.getBoundingClientRect().height ?? 0);
      if (h !== last) {
        last = h;
        send({ type: "height", height: h });
      }
    };
    const ro = new ResizeObserver(report);
    if (rootRef.current) ro.observe(rootRef.current);
    report();
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  return (
    <div ref={rootRef} className="ew-root" data-theme={theme}>
      {init ? (
        <CollabEditor key={`${init.serverUrl}|${init.docId}|${init.token}`} init={init} theme={theme} readOnly={readOnly} />
      ) : (
        <p className="ew-waiting" data-testid="waiting">
          Waiting for init…
        </p>
      )}
    </div>
  );
}
