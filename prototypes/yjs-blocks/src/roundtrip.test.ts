import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { PartialBlock } from "@blocknote/core";
import { sampleBlocks } from "./fixtures.js";
import { FRAGMENT, blocksToUpdate, docToBlocks, editor, updateToBlocks } from "./convert.js";

/** Expand the fixture to what BlockNote returns: default props filled in, string content as text node arrays, children always present. */
const DEFAULT_PROPS = { backgroundColor: "default", textColor: "default", textAlignment: "left" };
function expected(blocks: PartialBlock[]): unknown[] {
  return blocks.map((b) => {
    const props: Record<string, unknown> =
      b.type === "codeBlock" ? { language: "text", ...b.props } : { ...DEFAULT_PROPS, ...(b.type === "heading" ? { isToggleable: false } : {}), ...b.props };
    const content = typeof b.content === "string" ? (b.content === "" ? [] : [{ type: "text", text: b.content, styles: {} }]) : b.content;
    return { id: b.id, type: b.type, props, content, children: expected((b.children ?? []) as PartialBlock[]) };
  });
}

describe("blocks <-> Y.Doc round trip (server-util)", () => {
  it("blocks -> Y.Doc -> blocks equals the input with only default normalisation", () => {
    const doc = editor.blocksToYDoc(sampleBlocks, FRAGMENT);
    expect(docToBlocks(doc)).toEqual(expected(sampleBlocks));
  });

  it("blocks -> update bytes -> new Y.Doc -> blocks is the same", () => {
    const bytes = blocksToUpdate(sampleBlocks);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(updateToBlocks(bytes)).toEqual(expected(sampleBlocks));
  });

  it("is idempotent: a second round trip changes nothing", () => {
    const once = updateToBlocks(blocksToUpdate(sampleBlocks));
    const twice = updateToBlocks(blocksToUpdate(once));
    expect(twice).toEqual(once);
  });

  it("keeps toggle list items, nested toggles and toggleable headings with children", () => {
    const out = updateToBlocks(blocksToUpdate(sampleBlocks));
    const tg1 = out.find((b) => b.id === "tg1")!;
    expect(tg1.type).toBe("toggleListItem");
    expect(tg1.children.map((c) => c.type)).toEqual(["paragraph", "toggleListItem"]);
    expect(tg1.children[1].children[0].content).toEqual([
      { type: "text", text: "Deep ", styles: {} },
      { type: "text", text: "bold", styles: { bold: true } },
    ]);
    const th1 = out.find((b) => b.id === "th1")!;
    expect(th1.props).toMatchObject({ level: 3, isToggleable: true });
    expect(th1.children.map((c) => c.id)).toEqual(["th1p", "th1t"]);
    expect(th1.children[1].children[0].id).toBe("th1tp");
  });

  it("keeps code block language and newlines, link href, check state", () => {
    const out = updateToBlocks(blocksToUpdate(sampleBlocks));
    const code = out.find((b) => b.id === "code1")!;
    expect(code.props).toEqual({ language: "typescript" });
    expect(code.content).toEqual([{ type: "text", text: "const a: number = 1;\nconsole.log(a);", styles: {} }]);
    expect(out.find((b) => b.id === "c1")!.props).toMatchObject({ checked: true });
    expect(JSON.stringify(out.find((b) => b.id === "p1")!.content)).toContain('"href":"https://example.com/a?b=1"');
  });

  it("fragment name matters: the default 'prosemirror' fragment does not see client content", () => {
    const doc = editor.blocksToYDoc(sampleBlocks, FRAGMENT);
    expect(doc.getXmlFragment(FRAGMENT).length).toBeGreaterThan(0);
    const other = editor.yDocToBlocks(doc); // default fragment name "prosemirror"
    expect(other.filter((b) => b.content && (b.content as unknown[]).length > 0)).toEqual([]);
  });

  it("blocksToYXmlFragment fills a fragment of an existing doc (initial import only)", () => {
    const doc = new Y.Doc();
    editor.blocksToYXmlFragment(docToBlocks(editor.blocksToYDoc(sampleBlocks, FRAGMENT)), doc.getXmlFragment(FRAGMENT));
    expect(docToBlocks(doc)).toEqual(expected(sampleBlocks));
  });
});
