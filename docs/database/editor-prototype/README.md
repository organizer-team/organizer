# Editor prototype: block editor with toggles and real-time co-editing

Question this answers: can a block editor with toggle blocks, lists and checklists be co-edited
in real time and stored in the `documents` table of the database design?

Stack: BlockNote 0.57 (TipTap/ProseMirror), Yjs CRDT, Hocuspocus 4.9 sync server, React 19, Vite.

## Run

```sh
npm install --legacy-peer-deps
npm run server        # Hocuspocus on ws://localhost:1234, state in ./data/*.bin
npm run dev           # http://localhost:5173/?doc=demo&user=alice
npm run e2e           # needs both of the above; uses Playwright (NODE_PATH must resolve `playwright`)
```

Open the dev URL in two browsers with different `user` values to co-edit one document.

## What `e2e.cjs` checks (all pass)

1. Two browsers join one document; a tree built in one (heading, toggle list item with nested
   paragraph and bullet, toggleable heading with children, checklist, bullet) is identical in the other.
2. A toggle created through the real UI (slash menu, "Toggle List") in one browser appears in the other.
3. Concurrent edits to different blocks both survive.
4. Collapsing or expanding a toggle changes only the view, not the stored block tree.
5. A client that joins later loads the stored document from the server.
6. The block tree serialises to JSON (`sample-content.json`), which is what goes into `documents.content`.

## Mapping to the database design

| Prototype | Database |
| --- | --- |
| Yjs state saved by `onStoreDocument` | `documents.ydoc` |
| `editor.document` (JSON block tree) | `documents.content` |
| plain text of the blocks | `documents.plain_text` (feeds `search`) |
| a checkpoint (everyone left, every N minutes, "Save version") | `create_document_checkpoint(doc, authors)` |

This prototype stores state in files; the real server would write to PostgreSQL, set
`app.user_id` per connection after checking the user's role in the space, and open the document
read-only for `viewer`. Notes from the run:

- BlockNote 0.57 needs `withCollaboration(...)` from `@blocknote/core/yjs` (the old `collaboration`
  option alone silently does nothing) and the optional peers `y-prosemirror` and `y-protocols`.
- `@mantine/core` 9 works with React 19 here; React 18 failed with a render error.
