// Prototype sync server: Hocuspocus (WebSocket) that keeps one Yjs document per name
// and stores its state in ./data/<name>.bin. In the real system this storage is
// documents.ydoc, and checkpoints call create_document_checkpoint().
import { Server } from '@hocuspocus/server';
import * as Y from 'yjs';
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve('data');
fs.mkdirSync(dir, { recursive: true });
const file = (name) => path.join(dir, `${encodeURIComponent(name)}.bin`);

const server = new Server({
  port: 1234,
  debounce: 500,
  async onConnect({ documentName }) { console.log('connect', documentName); },
  async onChange({ documentName, update }) { console.log('change', documentName, update.length); },
  async onLoadDocument({ document, documentName }) {
    if (fs.existsSync(file(documentName))) {
      Y.applyUpdate(document, fs.readFileSync(file(documentName)));
    }
    return document;
  },
  async onStoreDocument({ document, documentName }) {
    fs.writeFileSync(file(documentName), Y.encodeStateAsUpdate(document));
  },
});

server.listen();
console.log('hocuspocus listening on ws://localhost:1234');
