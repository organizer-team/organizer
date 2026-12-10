// Server-side BlockNote <-> Yjs conversion helpers used by tests and bench.
import { ServerBlockNoteEditor } from "@blocknote/server-util";
import type { Block, PartialBlock } from "@blocknote/core";
import * as Y from "yjs";
import { updateYFragment } from "y-prosemirror";

/** Must match the client: `ydoc.getXmlFragment('blocknote')`. server-util defaults to "prosemirror". */
export const FRAGMENT = "blocknote";

export const editor = ServerBlockNoteEditor.create();

export function blocksToUpdate(blocks: PartialBlock[]): Uint8Array {
  return Y.encodeStateAsUpdate(editor.blocksToYDoc(blocks, FRAGMENT));
}

export function docToBlocks(doc: Y.Doc): Block[] {
  return editor.yDocToBlocks(doc, FRAGMENT);
}

export function updateToBlocks(update: Uint8Array): Block[] {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  const blocks = docToBlocks(doc);
  doc.destroy();
  return blocks;
}

/**
 * Restore: diff `blocks` into the LIVE fragment of `doc` in one Yjs transaction.
 * y-prosemirror's updateYFragment (the routine the sync plugin uses for every
 * editor transaction) compares the ProseMirror tree with the Y tree and only
 * inserts/deletes/changes what differs, so connected clients get a normal,
 * incremental Yjs update.
 */
export function restoreBlocksInto(doc: Y.Doc, blocks: PartialBlock[], origin: unknown = "restore"): void {
  const pmNode = editor._blocksToProsemirrorNode(blocks);
  const fragment = doc.getXmlFragment(FRAGMENT);
  doc.transact(() => {
    updateYFragment(doc, fragment, pmNode, { mapping: new Map(), isOMark: new Map() });
  }, origin);
}
