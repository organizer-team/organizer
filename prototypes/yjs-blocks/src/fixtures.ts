// Sample BlockNote document covering every block type the prototype checks.
// Uses only the default BlockNote schema (as the browser prototype does).
import type { PartialBlock } from "@blocknote/core";

const t = (text: string, styles: Record<string, unknown> = {}) => ({ type: "text" as const, text, styles });

export const sampleBlocks: PartialBlock[] = [
  { id: "h1", type: "heading", props: { level: 1 }, content: "Project notes" },
  {
    id: "p1",
    type: "paragraph",
    content: [
      t("Plain, "),
      t("bold", { bold: true }),
      t(", "),
      t("italic", { italic: true }),
      t(", "),
      t("both", { bold: true, italic: true }),
      t(" and a "),
      { type: "link", href: "https://example.com/a?b=1", content: [t("link")] },
      t("."),
    ],
  },
  { id: "h2", type: "heading", props: { level: 2 }, content: "Lists" },
  {
    id: "b1",
    type: "bulletListItem",
    content: "Bullet one",
    children: [{ id: "b1a", type: "bulletListItem", content: "Nested bullet" }],
  },
  { id: "n1", type: "numberedListItem", content: "Number one" },
  { id: "n2", type: "numberedListItem", content: "Number two", children: [{ id: "n2a", type: "paragraph", content: "Nested paragraph" }] },
  { id: "c1", type: "checkListItem", props: { checked: true }, content: "Done item" },
  { id: "c2", type: "checkListItem", props: { checked: false }, content: "Open item" },
  {
    id: "tg1",
    type: "toggleListItem",
    content: "Outer toggle",
    children: [
      { id: "tg1p", type: "paragraph", content: "Inside outer toggle" },
      {
        id: "tg2",
        type: "toggleListItem",
        content: "Inner toggle",
        children: [{ id: "tg2p", type: "paragraph", content: [t("Deep ", {}), t("bold", { bold: true })] }],
      },
    ],
  },
  {
    id: "th1",
    type: "heading",
    props: { level: 3, isToggleable: true },
    content: "Toggleable heading",
    children: [
      { id: "th1p", type: "paragraph", content: "Heading child" },
      { id: "th1t", type: "toggleListItem", content: "Toggle under heading", children: [{ id: "th1tp", type: "paragraph", content: "x" }] },
    ],
  },
  { id: "code1", type: "codeBlock", props: { language: "typescript" }, content: "const a: number = 1;\nconsole.log(a);" },
  { id: "end", type: "paragraph", content: "" },
];

/** A newer version of the document used by the restore test (some blocks changed, one removed, one added). */
export const newerBlocks: PartialBlock[] = sampleBlocks
  .filter((b) => b.id !== "tg1")
  .map((b) => (b.id === "h1" ? ({ ...b, content: "Project notes (edited)" } as PartialBlock) : b))
  .concat([{ id: "new1", type: "paragraph", content: "Added later" }]);

/** About `n` blocks made by repeating the fixture with fresh ids. */
export function manyBlocks(n: number): PartialBlock[] {
  const out: PartialBlock[] = [];
  const count = (bs: PartialBlock[]): number => bs.reduce((s, b) => s + 1 + count((b.children ?? []) as PartialBlock[]), 0);
  const per = count(sampleBlocks);
  const reId = (bs: PartialBlock[], k: number): PartialBlock[] =>
    bs.map((b) => ({ ...b, id: `${b.id}-${k}`, children: reId((b.children ?? []) as PartialBlock[], k) }) as PartialBlock);
  for (let k = 0; out.length * 0 + k * per < n; k++) out.push(...reId(sampleBlocks, k));
  return out;
}
