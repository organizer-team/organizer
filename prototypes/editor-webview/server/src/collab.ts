// Minimal in-memory Hocuspocus server for the WebView editor prototype.
// Auth: fake tokens `editor:<name>` (read-write) and `viewer:<name>` (read-only); anything else is rejected.
// Documents live in memory only (no persistence).
import { Server } from "@hocuspocus/server";
import { parseFakeToken } from "@ew/shared";

export interface CollabOptions {
  port?: number;
  host?: string;
  quiet?: boolean;
}

export async function startCollabServer(opts: CollabOptions = {}) {
  const quiet = opts.quiet ?? true;
  const server = new Server({
    port: opts.port ?? 1234,
    address: opts.host ?? "0.0.0.0",
    quiet,
    stopOnSignals: false,
    debounce: 200,
    async onAuthenticate({ token, connectionConfig, documentName }) {
      const parsed = parseFakeToken(token ?? "");
      if (!parsed) throw new Error("invalid token");
      if (parsed.role === "viewer") connectionConfig.readOnly = true;
      if (!quiet) console.log(`auth ${parsed.role}:${parsed.name} -> ${documentName}`);
      return { user: parsed };
    },
  });
  await server.listen();
  return {
    server,
    port: server.address.port as number,
    async stop() {
      await server.destroy();
    },
  };
}
