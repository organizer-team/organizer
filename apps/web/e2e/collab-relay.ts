import { Server } from '@hocuspocus/server';
import { blocknoteFragment, yDocToBlocks } from '@organizer/editor';
import * as Y from 'yjs';

/**
 * A small in-process co-editing server for the e2e tests: a real Hocuspocus server (the same
 * protocol and fragment as `apps/collab`) without a database. Documents live in memory for the
 * relay's lifetime; `{type:"checkpoint"}` and `{type:"restore"}` answer like collab (a checkpoint
 * without changes: `created: false`; a restore only while no other socket is connected). Viewers
 * are named per document (`viewerDocs`) because the mocked sign-in is always the same user.
 * Started by `e2e/documents.spec.ts` in its worker, so the mocked API (`mockApi({ relay })`) reads
 * the revisions from it.
 */
export const RELAY_PORT = 4190;

export interface RelayRevision {
  version: number;
  manual: boolean;
  restore: boolean;
  createdAt: string;
  update: Uint8Array;
}

export interface Relay {
  revisions: Map<string, RelayRevision[]>;
  viewerDocs: Set<string>;
  /** Set by `mockApi`: bumps the document's version (a checkpoint or restore is a revision). */
  bumpVersion: (docId: string) => number;
  /** The block tree as of a version (the latest revision at or before it). */
  contentAt: (docId: string, version: number) => unknown[];
  /** The block tree the relay last stored (its debounced store), `[]` before any. */
  storedContent: (docId: string) => unknown[];
  stop: () => Promise<void>;
}

const docIdOf = (name: string) => name.replace(/^document:/, '');

export async function startRelay(port = RELAY_PORT): Promise<Relay> {
  const stored = new Map<string, Uint8Array>();
  const relay: Relay = {
    revisions: new Map(),
    viewerDocs: new Set(),
    bumpVersion: () => 1,
    contentAt(docId, version) {
      const rev = [...(relay.revisions.get(docId) ?? [])]
        .reverse()
        .find((r) => r.version <= version);
      if (!rev) return [];
      const doc = new Y.Doc();
      Y.applyUpdate(doc, rev.update);
      return yDocToBlocks(doc);
    },
    storedContent(docId) {
      const state = stored.get(`document:${docId}`);
      if (!state) return [];
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      return yDocToBlocks(doc);
    },
    stop: async () => {
      await server.destroy();
    },
  };
  const lastVector = new Map<string, string>();
  const record = (docId: string, doc: Y.Doc, kind: { manual: boolean; restore: boolean }) => {
    const version = relay.bumpVersion(docId);
    const list = relay.revisions.get(docId) ?? [];
    list.push({
      version,
      ...kind,
      createdAt: new Date().toISOString(),
      update: Y.encodeStateAsUpdate(doc),
    });
    relay.revisions.set(docId, list);
    lastVector.set(docId, Buffer.from(Y.encodeStateVector(doc)).toString('base64'));
    return version;
  };

  const server = new Server({
    name: 'organizer-e2e-relay',
    port,
    address: '127.0.0.1',
    quiet: true,
    stopOnSignals: false,
    debounce: 100,
    onAuthenticate({ token, documentName, connectionConfig }) {
      if (!token) throw new Error('missing_token');
      if (relay.viewerDocs.has(docIdOf(documentName))) connectionConfig.readOnly = true;
      return Promise.resolve({});
    },
    onLoadDocument({ documentName, document }) {
      const state = stored.get(documentName);
      if (state) Y.applyUpdate(document, state);
      return Promise.resolve();
    },
    onStoreDocument({ documentName, document }) {
      stored.set(documentName, Y.encodeStateAsUpdate(document));
      return Promise.resolve();
    },
    onStateless({ connection, document, payload }) {
      const send = (m: unknown) => connection.sendStateless(JSON.stringify(m));
      if (connection.readOnly) return Promise.resolve(send({ type: 'error', code: 'forbidden' }));
      const docId = docIdOf(document.name);
      const msg = JSON.parse(payload) as { type: string; version?: number };
      if (msg.type === 'checkpoint') {
        const vector = Buffer.from(Y.encodeStateVector(document)).toString('base64');
        const list = relay.revisions.get(docId) ?? [];
        if (lastVector.get(docId) === vector && list.length > 0) {
          send({ type: 'checkpoint_done', version: list.at(-1)!.version, created: false });
        } else {
          const version = record(docId, document, { manual: true, restore: false });
          send({ type: 'checkpoint_done', version, created: true });
        }
        return Promise.resolve();
      }
      if (msg.type === 'restore') {
        if (document.getConnectionsCount() > 1) {
          send({ type: 'error', code: 'others_connected' });
          return Promise.resolve();
        }
        const rev = [...(relay.revisions.get(docId) ?? [])]
          .reverse()
          .find((r) => r.version <= (msg.version ?? 0));
        if (!rev) {
          send({ type: 'error', code: 'not_found' });
          return Promise.resolve();
        }
        const old = new Y.Doc();
        Y.applyUpdate(old, rev.update);
        const from = blocknoteFragment(old);
        const to = blocknoteFragment(document);
        document.transact(() => {
          to.delete(0, to.length);
          const nodes = from.toArray().filter((n) => !(n instanceof Y.XmlHook));
          to.insert(
            0,
            nodes.map((n) => (n as Y.XmlElement | Y.XmlText).clone()),
          );
        });
        const version = record(docId, document, { manual: false, restore: true });
        send({ type: 'restore_done', version });
      }
      return Promise.resolve();
    },
  });
  await server.listen();
  return relay;
}
