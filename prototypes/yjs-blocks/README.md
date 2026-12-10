# yjs-blocks prototype

Node-only check that the collaboration server can convert between the Yjs state of a document (`documents.ydoc`) and BlockNote blocks JSON (`documents.content`), and can restore an old revision into a live, co-edited document. No database, no UI, no browser.

## Run

From the repository root (pnpm is not installed globally):

```sh
npx -y pnpm@12.26.0 --dir prototypes/yjs-blocks install
npx -y pnpm@12.26.0 --dir prototypes/yjs-blocks test    # vitest, 3 files / 10 tests
npx -y pnpm@12.26.0 --dir prototypes/yjs-blocks bench   # tsx --expose-gc src/bench.ts [blocks] [iterations]
```

The package has its own `pnpm-workspace.yaml` (`packages: []`, and `allowBuilds` for esbuild, needed by tsx) so pnpm treats it as its own root. The tests write `out/<doc>.ydoc` and `out/<doc>.json` (gitignored).

## Versions (pinned, latest stable on 2026-12-08)

| Package | Version |
|---|---|
| @blocknote/core, @blocknote/server-util | 0.57.1 |
| yjs | 13.6.33 |
| @hocuspocus/server, @hocuspocus/provider | 4.10.0 |
| y-prosemirror | 1.3.7 |
| ws | 8.23.1 |
| vitest 5.1.2, tsx 4.23.15, typescript 7.0.2, pnpm 12.26.0, Node | v24.21.0 |

## Files

- `src/fixtures.ts`: sample document (headings, bold/italic/link, bullet/numbered/check lists, nested blocks, toggle list item containing a toggle, toggleable heading with children, code block with language); `newerBlocks`; `manyBlocks(n)`.
- `src/convert.ts`: `blocksToUpdate`, `updateToBlocks`, `docToBlocks`, `restoreBlocksInto` (the live restore).
- `src/testkit.ts`: in-process Hocuspocus server (ephemeral port, `onStoreDocument` writes both files) and Node provider client.
- `src/roundtrip.test.ts`, `src/hocuspocus.test.ts`, `src/restore.test.ts`, `src/bench.ts`.

## Answers

### Q1. Server-side conversion in plain Node

Yes. `ServerBlockNoteEditor.create()` (from `@blocknote/server-util`, uses jsdom internally) works in plain Node with no DOM setup:

- Y.Doc to blocks: `editor.yDocToBlocks(ydoc, "blocknote")`, or `editor.yXmlFragmentToBlocks(ydoc.getXmlFragment("blocknote"))`. From bytes: `Y.applyUpdate(new Y.Doc(), bytes)` first.
- Blocks to Y.Doc: `editor.blocksToYDoc(blocks, "blocknote")`, then `Y.encodeStateAsUpdate(doc)` for the bytes; `editor.blocksToYXmlFragment(blocks, fragment)` fills an existing fragment.
- The fragment name must be passed: server-util defaults to `"prosemirror"`, the client uses `ydoc.getXmlFragment('blocknote')`. With the default name the server sees an empty document (test "fragment name matters").
- The JSDoc of `blocksToYDoc`/`blocksToYXmlFragment` warns: only for the first import, never to rehydrate a doc once collaboration has begun (new Yjs items, history lost). Load stored `ydoc` bytes instead.

### Q2. Round trip losslessness

For every block type in the fixture the round trip blocks to Y.Doc to blocks (also through encoded bytes) is lossless apart from normalisation (`roundtrip.test.ts`, all tests). A second round trip changes nothing (idempotent). Ids, nesting, toggle list items with nested toggles, toggleable headings (`isToggleable: true`) with children, check state, code language, newlines in code, link href, and bold+italic combinations are kept.

Normalisation, which is not a content loss:
- Default props are added: `backgroundColor: "default"`, `textColor: "default"`, `textAlignment: "left"` on all non-code blocks; `isToggleable: false` on headings; code blocks get only `language` (default `"text"`).
- String `content` becomes `[{ type: "text", text, styles: {} }]`; `""` becomes `[]`.
- `children: []` is always present.

Not stored at all (observed in the fixture output, not asserted by a test): the open/closed state of toggles. So the stored `content` should always be the output of `yDocToBlocks`, never the client's input.

### Q3. Inside Hocuspocus

`hocuspocus.test.ts` ("client edits; onStoreDocument writes ydoc bytes and blocks JSON containing the edit"): an in-process `new Server({ port: 0, debounce: 50, ... })`; `onLoadDocument` seeds the doc with stored bytes (as loading `documents.ydoc` would); a Node client is `new HocuspocusProvider({ websocketProvider: new HocuspocusProviderWebsocket({ url, WebSocketPolyfill: ws }), name, document })` plus `provider.attach()` (Node 24 has a global WebSocket, the `ws` polyfill is passed explicitly anyway). The client makes a structural edit (via the ProseMirror diff, see Q4) and a raw `Y.XmlText.insert` in a heading. `onStoreDocument` runs `Y.encodeStateAsUpdate(document)` and `editor.yDocToBlocks(document, "blocknote")` and writes `out/hp-doc.ydoc` and `out/hp-doc.json`. The test checks both files exist, the JSON has both edits, and that decoding the `.ydoc` gives the same JSON. `server.destroy()` in `afterAll`; vitest exits without hanging handles.

### Q4. Restore into a live document

Working approach (`convert.ts` `restoreBlocksInto`, `restore.test.ts`):

```ts
const pmNode = editor._blocksToProsemirrorNode(oldBlocks);           // server-util
doc.transact(() => updateYFragment(doc, doc.getXmlFragment("blocknote"), pmNode,
  { mapping: new Map(), isOMark: new Map() }));                      // y-prosemirror
```

run on the server through `const conn = await hocuspocus.openDirectConnection(name); await conn.transact(doc => restoreBlocksInto(doc, oldBlocks)); await conn.disconnect();`. `updateYFragment` is the routine the y-prosemirror sync plugin runs for every editor transaction: it diffs the ProseMirror tree against the Y tree and only inserts, deletes or changes what differs, in the same Y.Doc. Test "server-side restore reaches a second connected client as an incremental Yjs update": client A edits the doc to a newer state (toggle tree removed, heading renamed, block added), the server restores the old blocks JSON, and client B receives the restore as normal Yjs update(s) (the test asserts at least one, smaller than half the full state) and ends with exactly the old blocks (toggle list with nested toggle and toggleable heading included); client A too; the server stores the restored state.

Measured: the restore update seen by client B was 1242 bytes against a full state of 3869 bytes; in the comparison test a wholesale replace (clear fragment + `blocksToYXmlFragment`) costs 4376 bytes against 1299 bytes for the diff, and gives new Y nodes for every block.

Finding on identity: the diff keeps Y nodes of the unchanged prefix (suffix reuse is not shown by any test), but after the point where a block is inserted it reuses Y nodes by position and rewrites them in place (attributes including `id`, and content). Logged reuse: `h1->h1, p1->p1, h2->h2, b1->b1, n1->n1, n2->n2, c1->c1, c2->c2, th1->tg1, code1->th1, end->code1, new1->end`. The result is correct, but an edit another user makes concurrently inside one of those shifted blocks may merge into a different block, and the update is larger than a minimal id-aware diff. `updateYFragment` is marked `@private @unstable` in y-prosemirror.

Alternative not chosen: a full `BlockNoteEditor` bound to the live doc with `withCollaboration` on the server; it needs a mounted ProseMirror view, which server-util does not provide.

### Q5. Cost

Bench (`pnpm bench`, 1,000 blocks = 600 top level + nested, 5 iterations, heap delta after forced GC):

```
node v24.21.0; blocks: 1000 (600 top level); Yjs state 225221 B; blocks JSON 222301 B
module import (server-util + jsdom + BlockNote) 433 ms
┌─────────┬─────────────────────────────────────────────────────────────┬──────┬──────┬─────────────┬─────────┐
│ (index) │ op                                                          │ iter │ ms   │ heapDeltaMB │ rssMB   │
├─────────┼─────────────────────────────────────────────────────────────┼──────┼──────┼─────────────┼─────────┤
│ 0       │ 'blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate)' │ 1    │ 33.8 │ '17.6'      │ '160.9' │
│ 1       │ 'blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate)' │ 2    │ 29.1 │ '16.3'      │ '160.9' │
│ 2       │ 'blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate)' │ 3    │ 28.1 │ '16.6'      │ '160.9' │
│ 3       │ 'blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate)' │ 4    │ 35.3 │ '16.6'      │ '160.9' │
│ 4       │ 'blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate)' │ 5    │ 30.8 │ '16.8'      │ '160.9' │
│ 5       │ 'Yjs update -> blocks (applyUpdate + yDocToBlocks)'         │ 1    │ 41.4 │ '21.6'      │ '161.2' │
│ 6       │ 'Yjs update -> blocks (applyUpdate + yDocToBlocks)'         │ 2    │ 41.7 │ '21.3'      │ '164.8' │
│ 7       │ 'Yjs update -> blocks (applyUpdate + yDocToBlocks)'         │ 3    │ 35.2 │ '20.6'      │ '164.8' │
│ 8       │ 'Yjs update -> blocks (applyUpdate + yDocToBlocks)'         │ 4    │ 39.1 │ '20.5'      │ '164.8' │
│ 9       │ 'Yjs update -> blocks (applyUpdate + yDocToBlocks)'         │ 5    │ 36.8 │ '20.4'      │ '164.8' │
│ 10      │ 'load live doc + restore diff (1 block changed)'            │ 1    │ 46.7 │ '29.6'      │ '173.0' │
│ 11      │ 'load live doc + restore diff (1 block changed)'            │ 2    │ 47.5 │ '29.1'      │ '176.9' │
│ 12      │ 'load live doc + restore diff (1 block changed)'            │ 3    │ 42.6 │ '29.2'      │ '177.2' │
│ 13      │ 'load live doc + restore diff (1 block changed)'            │ 4    │ 42.9 │ '28.8'      │ '177.3' │
│ 14      │ 'load live doc + restore diff (1 block changed)'            │ 5    │ 45.6 │ '28.8'      │ '177.4' │
└─────────┴─────────────────────────────────────────────────────────────┴──────┴──────┴─────────────┴─────────┘
┌───────────────────────────────────────────────────────────┬──────────┐
│ (index)                                                   │ medianMs │
├───────────────────────────────────────────────────────────┼──────────┤
│ blocks -> Yjs update (blocksToYDoc + encodeStateAsUpdate) │ 30.8     │
│ Yjs update -> blocks (applyUpdate + yDocToBlocks)         │ 39.1     │
│ load live doc + restore diff (1 block changed)            │ 45.6     │
└───────────────────────────────────────────────────────────┴──────────┘
final rss 177.4 MB, heapUsed 55.1 MB
```

About 30-40 ms per direction for 1,000 blocks, about 17-21 MB transient heap; the restore row includes loading the 225 KB doc. Importing server-util (BlockNote + jsdom) takes about 0.45 s once per process, and the process sits at about 160-180 MB RSS.

Install size: the whole `node_modules` (with dev tools) is 163 MB; a production-only install (`pnpm install --prod`) is 73 MB. Of that, jsdom 8.7 MB, react-dom 8.0 MB, react 0.3 MB (react/react-dom are peer dependencies of server-util and are pulled in), @blocknote/core 6.5 MB, @blocknote/react 2.5 MB, @tiptap 7.2 MB (sizes of the package directories themselves, not their transitive dependencies).

## Lossy cases

- None for the block types tested; only the normalisation listed in Q2.
- Toggle open/closed state is not in the document (observation, not asserted by a test).
- `blocksToYDoc` on an existing document is lossy for collaboration: new Yjs items, history and merges with offline clients break. Use it only to create a document that has no `ydoc` yet.

## Recommendation for the collaboration server

1. `onLoadDocument`: apply `documents.ydoc` bytes; only if `ydoc` is null and `content` exists, build it once with `blocksToYDoc(content, "blocknote")`.
2. `onStoreDocument` (debounced): `ydoc = Y.encodeStateAsUpdate(document)`, `content = editor.yDocToBlocks(document, "blocknote")`; write both, and the revision snapshot, in one transaction. Keep a single `ServerBlockNoteEditor` per process (created at start, about 0.45 s).
3. Restore: load the old revision's `content`, apply it with `restoreBlocksInto` through `openDirectConnection(...).transact`, so connected editors get an ordinary update; the next `onStoreDocument` writes the new revision. Never replace the Y.Doc.
4. Always use the fragment name `"blocknote"` from one shared constant.

## Open risks

- `updateYFragment` is a private, unstable y-prosemirror API; pin versions and keep `restore.test.ts` as a guard on upgrades.
- Positional reuse of Y nodes during restore (Q4) can misplace concurrent edits made during the restore; a restore is rare and could be announced to clients (stateless message) or done while the document has a short edit lock.
- Custom blocks (if added later) must use the same schema on server and client; `ServerBlockNoteEditor.create({ schema })` must get the client's schema (not tested here: unknown nodes are expected to fail or be dropped).
- About 30-40 ms of synchronous CPU per 1,000 blocks per store, on the event loop of the collaboration server; large documents or many stores at once may need a worker thread.
- jsdom and react are runtime dependencies of the collaboration server (about 17 MB plus transitive deps).
