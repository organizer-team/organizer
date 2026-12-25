import { render, screen, waitFor } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { BLOCKNOTE_FRAGMENT } from '@organizer/editor/schema';
import { collaboratorColors } from '@organizer/tokens';
import { fakeCollabConnector } from '../../collab/fake-provider.ts';
import { mockMatchMedia } from '../../test-media.ts';
import { memberColor } from '../../collab/colors.ts';
import { DocumentEditor } from './DocumentEditor.tsx';

/** jsdom reports inline colours as rgb(). */
const hexToRgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${String(n >> 16)}, ${String((n >> 8) & 255)}, ${String(n & 255)})`;
};

const DOC = '00000000-0000-4000-8000-000000000101';

beforeEach(() => mockMatchMedia());

describe('DocumentEditor', () => {
  it('a remote caret shows the name label while the person moves, then hides it', async () => {
    const { connector, providers } = fakeCollabConnector();
    const session = connector(DOC);
    render(
      <DocumentEditor
        session={session}
        user={{ id: 'u-alex', name: 'Alex', color: collaboratorColors.light[0]! }}
        readOnly={false}
      />,
    );
    // some text to put the remote caret in
    const fragment = session.doc.getXmlFragment(BLOCKNOTE_FRAGMENT);
    const text = new Y.XmlText('Hello');
    act(() => {
      session.doc.transact(() => {
        // the ProseMirror shape of one paragraph block
        const group = new Y.XmlElement('blockGroup');
        const container = new Y.XmlElement('blockContainer');
        const paragraph = new Y.XmlElement('paragraph');
        fragment.delete(0, fragment.length);
        fragment.insert(0, [group]);
        group.insert(0, [container]);
        container.setAttribute('id', 'b1');
        container.insert(0, [paragraph]);
        paragraph.insert(0, [text]);
      });
    });
    await screen.findByText('Hello');
    const pos = Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(text, 2));
    const awareness = providers[0]!.awareness;
    act(() => {
      awareness.getStates().set(42, {
        // a colour from another theme: the receiver colours by id in its own theme
        user: { id: 'u-sam', name: 'Sam Lee', color: collaboratorColors.dark[1]! },
        cursor: { anchor: pos, head: pos },
      });
      awareness.emit('change', [{ added: [42], updated: [], removed: [] }, 'remote']);
    });
    const label = await screen.findByText('Sam Lee');
    expect(label).toHaveClass('bn-collaboration-cursor__label');
    expect(label.style.backgroundColor).toBe(hexToRgb(memberColor('u-sam', 'light')));
    const caret = label.closest('.bn-collaboration-cursor__base')!;
    // shown on move
    act(() => {
      awareness.emit('change', [{ added: [], updated: [42], removed: [] }, 'remote']);
    });
    await waitFor(() => expect(caret).toHaveAttribute('data-active'));
    // not persistent: hidden again about 2 s after the last move
    await waitFor(() => expect(caret).not.toHaveAttribute('data-active'), { timeout: 3000 });
  });
});
