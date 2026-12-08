// Bench: conversion cost for ~1,000 blocks in both directions, plus a live restore diff.
// Run: pnpm bench   (uses --expose-gc so heap deltas are measured after a GC)
const t0 = performance.now();
const { blocksToUpdate, updateToBlocks, restoreBlocksInto } = await import("./convert.js");
const { manyBlocks } = await import("./fixtures.js");
const Y = await import("yjs");
type PartialBlock = import("@blocknote/core").PartialBlock;
const importMs = performance.now() - t0;

const gc = (globalThis as { gc?: () => void }).gc ?? (() => {});
const mb = (n: number) => (n / 1024 / 1024).toFixed(1);
const count = (bs: { children?: unknown[] }[]): number =>
  bs.reduce((s, b) => s + 1 + count((b.children ?? []) as { children?: unknown[] }[]), 0);

const N = Number(process.argv[2] ?? 1000);
const ITER = Number(process.argv[3] ?? 5);
const blocks = manyBlocks(N);
const total = count(blocks);
const bytes = blocksToUpdate(blocks);
const json = updateToBlocks(bytes);
const jsonBytes = Buffer.byteLength(JSON.stringify(json));

type Row = { op: string; iter: number; ms: number; heapDeltaMB: string; rssMB: string };
const rows: Row[] = [];
function measure(op: string, fn: () => unknown) {
  for (let i = 1; i <= ITER; i++) {
    gc();
    const h0 = process.memoryUsage().heapUsed;
    const s = performance.now();
    const keep = fn();
    const ms = performance.now() - s;
    const m = process.memoryUsage();
    rows.push({ op, iter: i, ms: Math.round(ms * 10) / 10, heapDeltaMB: mb(m.heapUsed - h0), rssMB: mb(m.rss) });
    void keep;
  }
}

measure("blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate)", () => blocksToUpdate(json));
measure("Yjs update -> blocks (applyUpdate + yDocToBlocks)", () => updateToBlocks(bytes));
measure("load live doc + restore diff (1 block changed)", () => {
  const live = new Y.Doc();
  Y.applyUpdate(live, bytes);
  const changed = json.map((b, i) => (i === 5 ? ({ ...b, content: [{ type: "text" as const, text: "changed", styles: {} }] } as PartialBlock) : (b as PartialBlock)));
  const sv = Y.encodeStateVector(live);
  const s = performance.now();
  restoreBlocksInto(live, changed);
  const diffMs = performance.now() - s;
  return { diffMs, size: Y.encodeStateAsUpdate(live, sv).byteLength };
});

console.log(`node ${process.version}; blocks: ${total} (${blocks.length} top level); Yjs state ${bytes.byteLength} B; blocks JSON ${jsonBytes} B`);
console.log(`module import (server-util + jsdom + BlockNote) ${importMs.toFixed(0)} ms`);
console.table(rows);
const summary: Record<string, { medianMs: number }> = {};
for (const op of new Set(rows.map((r) => r.op))) {
  const ms = rows.filter((r) => r.op === op).map((r) => r.ms).sort((a, b) => a - b);
  summary[op] = { medianMs: ms[Math.floor(ms.length / 2)] };
}
console.table(summary);
console.log(`final rss ${mb(process.memoryUsage().rss)} MB, heapUsed ${mb(process.memoryUsage().heapUsed)} MB`);
