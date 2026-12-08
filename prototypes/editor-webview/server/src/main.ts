// Entry point: `pnpm server`. Binds to HOST (default 0.0.0.0, so phones on the LAN can connect) and PORT (default 1234).
import { networkInterfaces } from "node:os";
import { startCollabServer } from "./collab";

const port = Number(process.env.PORT ?? 1234);
const host = process.env.HOST ?? "0.0.0.0";
const { stop } = await startCollabServer({ port, host, quiet: false });
const lan = Object.values(networkInterfaces())
  .flat()
  .filter((i) => i && i.family === "IPv4" && !i.internal)
  .map((i) => `ws://${i!.address}:${port}`);
console.log(`hocuspocus listening on ws://${host}:${port}`);
if (lan.length) console.log(`LAN URLs for phones: ${lan.join(", ")}`);
const shutdown = () => void stop().then(() => process.exit(0));
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
