import { useEffect, useMemo, useRef } from "react";
import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";
import { withCollaboration } from "@blocknote/core/yjs";
import type { BlockNoteEditor } from "@blocknote/core";
import { useCreateBlockNote } from "@blocknote/react";
import { BlockNoteView } from "@blocknote/mantine";
// Inter font (@blocknote/core/fonts/inter.css) is NOT imported: inlined it adds ~0.47 MB; system fonts are used.
import "@blocknote/mantine/style.css";
import { FRAGMENT, type ConnectionStatus, type InitMessage, type Theme } from "@ew/shared";
import { send } from "./bridge";

const COLORS = ["#e03131", "#1971c2", "#2f9e44", "#f08c00", "#9c36b5"];

declare global {
  interface Window {
    // Test hook (also handy for debugging in a WebView inspector).
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __editor?: { editor: BlockNoteEditor<any, any, any>; provider: HocuspocusProvider; ydoc: Y.Doc };
  }
}

export function CollabEditor({ init, theme, readOnly }: { init: InitMessage; theme: Theme; readOnly: boolean }) {
  const { ydoc, provider } = useMemo(() => {
    const ydoc = new Y.Doc();
    let last: ConnectionStatus | null = null;
    const report = (status: ConnectionStatus) => {
      if (status !== last) {
        last = status;
        send({ type: "connection", status });
      }
    };
    const provider = new HocuspocusProvider({
      url: init.serverUrl,
      name: init.docId,
      document: ydoc,
      token: init.token,
      onStatus: ({ status }) => report(status as ConnectionStatus),
      // A server shutdown sends a document-level CLOSE message while the socket may stay open
      // (the provider would only notice after messageReconnectTimeout, 30 s); report it at once.
      onClose: () => report("disconnected"),
      onDisconnect: () => report("disconnected"),
      onAuthenticationFailed: ({ reason }) => send({ type: "error", code: "auth-failed", message: reason }),
    });
    return { ydoc, provider };
  }, [init]);

  useEffect(
    () => () => {
      provider.destroy();
      ydoc.destroy();
    },
    [provider, ydoc],
  );

  const name = init.userName ?? init.token.split(":")[1] ?? "anonymous";
  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        // HocuspocusProvider types awareness as `Awareness | null`; BlockNote expects `Awareness | undefined`.
        provider: provider as unknown as { awareness?: NonNullable<HocuspocusProvider["awareness"]> },
        fragment: ydoc.getXmlFragment(FRAGMENT),
        user: { name, color: COLORS[name.length % COLORS.length]! },
      },
    }),
    [provider],
  );
  window.__editor = { editor, provider, ydoc };

  // Focus / blur of the editing surface, reported to the host (e.g. to show a native toolbar).
  const wrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onIn = () => send({ type: "focus", focused: true });
    const onOut = (e: FocusEvent) => {
      if (!el.contains(e.relatedTarget as Node | null)) send({ type: "focus", focused: false });
    };
    el.addEventListener("focusin", onIn);
    el.addEventListener("focusout", onOut);
    return () => {
      el.removeEventListener("focusin", onIn);
      el.removeEventListener("focusout", onOut);
    };
  }, []);

  // Mobile: when the on-screen keyboard shrinks the visual viewport, keep the caret visible.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !wrapRef.current?.contains(sel.anchorNode)) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect.bottom > vv.height - 8 || rect.top < 0) {
        window.scrollBy({ top: rect.bottom - vv.height / 2, behavior: "smooth" });
      }
    };
    vv.addEventListener("resize", onResize);
    return () => vv.removeEventListener("resize", onResize);
  }, []);

  return (
    <div ref={wrapRef} className="ew-editor" data-readonly={readOnly ? "true" : "false"}>
      <BlockNoteView editor={editor} theme={theme} editable={!readOnly} />
    </div>
  );
}
