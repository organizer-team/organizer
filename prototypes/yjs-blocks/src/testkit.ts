// Test helpers: in-process Hocuspocus server and Node provider clients.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Server } from "@hocuspocus/server";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";
import { FRAGMENT, docToBlocks } from "./convert.js";

export const OUT_DIR = join(import.meta.dirname, "..", "out");

/** Starts a server on an ephemeral port. onStoreDocument writes `<name>.ydoc` (Yjs state) and `<name>.json` (blocks). */
export async function startServer(opts: { onLoad?: (name: string, doc: Y.Doc) => void } = {}) {
  const stores: { name: string; blocks: unknown[]; bytes: number }[] = [];
  const server = new Server({
    port: 0,
    address: "127.0.0.1",
    quiet: true,
    stopOnSignals: false,
    debounce: 50,
    maxDebounce: 200,
    async onLoadDocument({ document, documentName }) {
      opts.onLoad?.(documentName, document);
    },
    async onStoreDocument({ document, documentName }) {
      const state = Y.encodeStateAsUpdate(document);
      const blocks = docToBlocks(document);
      await mkdir(OUT_DIR, { recursive: true });
      await writeFile(join(OUT_DIR, `${documentName}.ydoc`), state);
      await writeFile(join(OUT_DIR, `${documentName}.json`), JSON.stringify(blocks, null, 2));
      stores.push({ name: documentName, blocks, bytes: state.byteLength });
    },
  });
  await server.listen();
  return { server, stores, url: `ws://127.0.0.1:${server.address.port}` };
}

export async function connectClient(url: string, name: string) {
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: WebSocket });
  const provider = new HocuspocusProvider({ websocketProvider: socket, name, document: doc });
  provider.attach();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("sync timeout")), 5000);
    if (provider.synced) return clearTimeout(timer), resolve();
    provider.on("synced", () => (clearTimeout(timer), resolve()));
  });
  return {
    doc,
    provider,
    fragment: doc.getXmlFragment(FRAGMENT),
    close() {
      provider.destroy();
      socket.destroy();
      doc.destroy();
    },
  };
}

export async function waitFor(check: () => boolean, ms = 5000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Finds the Y.XmlElement `blockContainer` with the given BlockNote id. */
export function findContainer(node: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement | undefined {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "blockContainer" && child.getAttribute("id") === id) return child;
    const found = findContainer(child, id);
    if (found) return found;
  }
  return undefined;
}
