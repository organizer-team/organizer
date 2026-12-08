import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { newerBlocks, sampleBlocks } from "./fixtures.js";
import { FRAGMENT, blocksToUpdate, docToBlocks, editor, restoreBlocksInto } from "./convert.js";
import { connectClient, findContainer, startServer, waitFor } from "./testkit.js";

const NAME = "restore-doc";
let ctx: Awaited<ReturnType<typeof startServer>>;

beforeAll(async () => {
  const seed = blocksToUpdate(sampleBlocks);
  ctx = await startServer({ onLoad: (name, doc) => name === NAME && Y.applyUpdate(doc, seed) });
});
afterAll(async () => {
  await ctx.server.destroy();
});

const topLevelIds = (f: Y.XmlFragment) =>
  ((f.get(0) as Y.XmlElement).toArray() as Y.XmlElement[]).map((c) => c.getAttribute("id") as string);
const ids = (doc: Y.Doc) => JSON.stringify(docToBlocks(doc));

describe("restore old blocks JSON into a live document", () => {
  it("server-side restore reaches a second connected client as an incremental Yjs update", async () => {
    // The old revision's blocks JSON as stored in documents.content / revisions (normalised by BlockNote).
    const oldJson = JSON.parse(JSON.stringify(docToBlocks(editor.blocksToYDoc(sampleBlocks, FRAGMENT))));

    const a = await connectClient(ctx.url, NAME);
    const b = await connectClient(ctx.url, NAME);

    // Client A moves the doc to a newer state (toggle tg1 removed, h1 renamed, new1 added).
    restoreBlocksInto(a.doc, newerBlocks, "client-a");
    await waitFor(() => ids(b.doc).includes("Added later"));
    expect(ids(b.doc)).not.toContain('"id":"tg1"');

    // Keep references to Y nodes of blocks that are equal in both versions.
    const before = new Map(topLevelIds(b.fragment).map((id) => [id, findContainer(b.fragment, id)!]));
    const fullStateBytes = Y.encodeStateAsUpdate(b.doc).byteLength;

    const updatesSeenByB: Uint8Array[] = [];
    b.doc.on("update", (u: Uint8Array) => updatesSeenByB.push(u));

    // Server side: restore through a direct connection to the live Hocuspocus document.
    const conn = await ctx.server.hocuspocus.openDirectConnection(NAME);
    await conn.transact((doc) => restoreBlocksInto(doc, oldJson));
    await conn.disconnect();

    await waitFor(() => ids(b.doc).includes('"id":"tg1"') && !ids(b.doc).includes("Added later"));
    expect(docToBlocks(b.doc)).toEqual(oldJson);
    expect(docToBlocks(a.doc)).toEqual(oldJson);

    // Toggle blocks came back with their nesting.
    const restored = docToBlocks(b.doc);
    const tg1 = restored.find((x) => x.id === "tg1")!;
    expect(tg1.type).toBe("toggleListItem");
    expect(tg1.children[1].type).toBe("toggleListItem");
    expect(restored.find((x) => x.id === "th1")!.props).toMatchObject({ isToggleable: true });

    // Incremental: same Y.Doc, untouched blocks keep their Y node identity, update much smaller than full state.
    // Which Y node now carries which block id (in-place reuse of Y nodes by updateYFragment):
    const reuse = [...before].map(([id, el]) => `${id}->${el.doc ? el.getAttribute("id") : "(deleted)"}`);
    console.log("top-level Y node reuse (old id -> id it carries now):", reuse.join(", "));
    expect(findContainer(b.fragment, "p1")).toBe(before.get("p1")); // unchanged prefix keeps identity
    expect(findContainer(b.fragment, "h2")).toBe(before.get("h2"));
    const restoreBytes = updatesSeenByB.reduce((s, u) => s + u.byteLength, 0);
    console.log(`restore update(s) received by client B: ${updatesSeenByB.length}, ${restoreBytes} bytes; full state ${fullStateBytes} bytes`);
    expect(updatesSeenByB.length).toBeGreaterThan(0);
    expect(restoreBytes).toBeLessThan(fullStateBytes / 2);

    // Server stores the restored state too.
    await waitFor(() => JSON.stringify(ctx.stores.at(-1)?.blocks ?? []).includes("Outer toggle"));

    a.close();
    b.close();
  });

  it("for comparison: wholesale replace (clear fragment + blocksToYXmlFragment) loses identity and sends the whole content", () => {
    const live = new Y.Doc();
    Y.applyUpdate(live, blocksToUpdate(newerBlocks));
    const p1Before = findContainer(live.getXmlFragment(FRAGMENT), "p1");
    const sv = Y.encodeStateVector(live);
    live.transact(() => {
      const f = live.getXmlFragment(FRAGMENT);
      f.delete(0, f.length);
      editor.blocksToYXmlFragment(docToBlocks(editor.blocksToYDoc(sampleBlocks, FRAGMENT)), f);
    });
    const naiveBytes = Y.encodeStateAsUpdate(live, sv).byteLength;

    const live2 = new Y.Doc();
    Y.applyUpdate(live2, blocksToUpdate(newerBlocks));
    const sv2 = Y.encodeStateVector(live2);
    restoreBlocksInto(live2, sampleBlocks);
    const diffBytes = Y.encodeStateAsUpdate(live2, sv2).byteLength;

    console.log(`wholesale replace: ${naiveBytes} bytes; updateYFragment diff: ${diffBytes} bytes`);
    expect(findContainer(live.getXmlFragment(FRAGMENT), "p1")).not.toBe(p1Before);
    expect(docToBlocks(live)).toEqual(docToBlocks(live2));
    expect(diffBytes).toBeLessThan(naiveBytes);
  });
});
