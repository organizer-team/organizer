// Starts (1) a static HTTP server for the BUILT single-file bundle (dist/index.html; no Vite dev server)
// and (2) the real Hocuspocus server from ../server. URLs are passed to the tests via env variables.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { startCollabServer } from "../../server/src/collab";

export const DIST_HTML = fileURLToPath(new URL("../dist/index.html", import.meta.url));

export default async function globalSetup() {
  if (!existsSync(DIST_HTML)) throw new Error(`missing ${DIST_HTML}: run the build first`);
  const html = readFileSync(DIST_HTML);
  const http = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/" || path === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  const collab = await startCollabServer({ port: 0, host: "127.0.0.1" });
  process.env.EW_BASE_URL = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  process.env.EW_WS_URL = `ws://127.0.0.1:${collab.port}`;
  process.env.EW_DIST_HTML = DIST_HTML;
  return async () => {
    await collab.stop();
    await new Promise((r) => http.close(r));
  };
}
