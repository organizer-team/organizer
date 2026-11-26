// Prototype: BlockNote editor with real-time co-editing over Yjs + Hocuspocus.
// URL params: ?doc=<document name>&user=<display name>
import React from 'react';
import { createRoot } from 'react-dom/client';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { withCollaboration } from '@blocknote/core/yjs';
import { useCreateBlockNote } from '@blocknote/react';
import { BlockNoteView } from '@blocknote/mantine';
import '@blocknote/core/fonts/inter.css';
import '@blocknote/mantine/style.css';

const params = new URLSearchParams(window.location.search);
const user = params.get('user') || 'anonymous';
const docName = params.get('doc') || 'demo';
const colors = ['#e03131', '#1971c2', '#2f9e44', '#f08c00', '#9c36b5'];

const ydoc = new Y.Doc();
const provider = new HocuspocusProvider({
  url: 'ws://localhost:1234',
  name: docName,
  document: ydoc,
});

function App() {
  const editor = useCreateBlockNote(
    withCollaboration({
      collaboration: {
        provider,
        fragment: ydoc.getXmlFragment('blocknote'),
        user: { name: user, color: colors[user.length % colors.length] },
      },
    }),
  );
  // exposed for the end-to-end test
  window.editor = editor;
  window.provider = provider;
  window.ydoc = ydoc;
  return <BlockNoteView editor={editor} />;
}

createRoot(document.getElementById('root')).render(<App />);
