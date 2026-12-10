import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as Y from "yjs";
import { newerBlocks, sampleBlocks } from "./fixtures.js";
import { blocksToUpdate, docToBlocks, restoreBlocksInto, updateToBlocks } from "./convert.js";
import { OUT_DIR, connectClient, findContainer, startServer, waitFor } from "./testkit.js";

const NAME = "hp-doc";
let ctx: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  // Seed like loading `documents.ydoc` from the database: apply stored bytes in onLoadDocument.
  const seed = blocksToUpdate(sampleBlocks);
  ctx = await startServer({ onLoad: (name, doc) => name === NAME && Y.applyUpdate(doc, seed) });
});
afterAll(async () => {
  await ctx.server.destroy();
});

describe("Hocuspocus + server-side conversion", () => {
  it("client edits; onStoreDocument writes ydoc bytes and blocks JSON containing the edit", async () => {
    const client = await connectClient(ctx.url, NAME);
    expect(docToBlocks(client.doc).map((b) => b.id)).toContain("tg1");

    // Edit 1: structural edit through the ProseMirror diff (removes tg1, adds new1, renames h1).
    restoreBlocksInto(client.doc, newerBlocks, "client-edit");
    // Edit 2: raw Yjs edit of the XmlFragment (insert text in the "Lists" heading).
    const h2 = findContainer(client.fragment, "h2")!;
    const text = (h2.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.insert(0, "Edited ");

    await waitFor(() => {
      const last = ctx.stores.at(-1);
      return !!last && JSON.stringify(last.blocks).includes("Added later") && JSON.stringify(last.blocks).includes("Edited Lists");
    });
    const ydocPath = join(OUT_DIR, `${NAME}.ydoc`);
    const jsonPath = join(OUT_DIR, `${NAME}.json`);
    expect(existsSync(ydocPath)).toBe(true);
    expect(existsSync(jsonPath)).toBe(true);
    const fromJson = JSON.parse(readFileSync(jsonPath, "utf8"));
    const fromBytes = updateToBlocks(new Uint8Array(readFileSync(ydocPath)));
    expect(fromBytes).toEqual(fromJson);
    expect(fromJson.find((b: { id: string }) => b.id === "h2").content[0].text).toBe("Edited Lists");
    expect(fromJson.find((b: { id: string }) => b.id === "h1").content[0].text).toBe("Project notes (edited)");
    expect(fromJson.some((b: { id: string }) => b.id === "tg1")).toBe(false);
    expect(fromJson.find((b: { id: string }) => b.id === "th1").props.isToggleable).toBe(true);
    client.close();
  });
});
