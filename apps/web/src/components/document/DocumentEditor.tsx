import '@blocknote/mantine/style.css';
import { filterSuggestionItems } from '@blocknote/core';
import { en } from '@blocknote/core/locales';
import { withCollaboration } from '@blocknote/core/yjs';
import { BlockNoteView } from '@blocknote/mantine';
import { editorTheme } from './theme.ts';
import {
  type DefaultReactSuggestionItem,
  getDefaultReactSlashMenuItems,
  type SuggestionMenuProps,
  SuggestionMenuController,
  useCreateBlockNote,
} from '@blocknote/react';
import { allowedSlashItems, BLOCKNOTE_FRAGMENT, schema } from '@organizer/editor/schema';
import type { ClipboardEvent, DragEvent } from 'react';
import { memberColor } from '../../collab/colors.ts';
import type { CollabSession } from '../../collab/session.ts';
import { useAppearance, type ResolvedTheme } from '../../lib/appearance.ts';
import { showToast } from '../../lib/toast.ts';

/** The toast of a pasted or dropped image or file (no file storage yet). */
export const IMAGES_LATER = 'Images are coming later';

/** The placeholders of an empty document (DC-01 c5). */
export const EMPTY_EDITABLE = 'Type “/” for commands';
export const EMPTY_READ_ONLY = 'This document is empty';

/** The accessible name of the editable text area. */
export const DOCUMENT_TEXT = 'Document text';

/**
 * The slash menu (our own markup instead of BlockNote's, which has no accessible name and an
 * unreachable scrolling list): a named, focusable listbox whose option ids match the editor's
 * `aria-activedescendant` (`bn-suggestion-menu-item-<i>`).
 */
function SlashMenu({
  items,
  selectedIndex,
  onItemClick,
}: SuggestionMenuProps<DefaultReactSuggestionItem>) {
  return (
    <div
      id="bn-suggestion-menu"
      role="listbox"
      aria-label="Insert block"
      tabIndex={0}
      className="max-h-80 w-64 overflow-y-auto rounded-xl border border-border-card bg-surface-raised p-1 text-ink shadow-lg"
    >
      {items.length === 0 && (
        <div className="px-2 py-1.5 text-sm text-muted">No matching blocks</div>
      )}
      {items.map((item, i) => (
        <div
          key={item.title}
          id={`bn-suggestion-menu-item-${String(i)}`}
          role="option"
          aria-selected={i === selectedIndex}
          className={`flex cursor-pointer flex-col rounded-md px-2 py-1.5 text-sm ${
            i === selectedIndex ? 'bg-surface-sunken' : 'hover:bg-surface-sunken'
          }`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onItemClick?.(item)}
        >
          <span className="font-medium">{item.title}</span>
          {item.subtext && <span className="text-xs text-muted">{item.subtext}</span>}
        </div>
      ))}
    </div>
  );
}

/**
 * Only files (an image or file pasted or dropped): refused. Rich text copied from another app often
 * carries an image rendition too; with `text/html` or `text/plain` present the text is pasted.
 */
const hasFiles = (data: DataTransfer | null) => {
  if (!data) return false;
  const files =
    data.files.length > 0 || Array.from(data.items ?? []).some((i) => i.kind === 'file');
  if (!files) return false;
  const types = Array.from(data.types ?? []);
  return !types.includes('text/html') && !types.includes('text/plain');
};

/**
 * The document text (DC-03…DC-06): BlockNote on the session's Y.Doc (fragment `blocknote`), the
 * block set of `@organizer/editor` (the slash menu lists exactly those blocks), remote carets in the
 * members' colours with the name shown on move and hover. Read only (viewers, archived): no slash
 * menu, side handle or toolbars. Pasted or dropped images and files are refused with a toast.
 */
export function DocumentEditor({
  session,
  user,
  readOnly,
}: {
  session: CollabSession;
  /** Me: id, name and my caret's colour (`#RRGGBB` from the tokens). */
  user: { id: string; name: string; color: string };
  readOnly: boolean;
}) {
  const { resolvedTheme } = useAppearance();
  const editor = useCreateBlockNote(
    withCollaboration({
      schema,
      // An accessible name; while editable a combobox (the slash menu sets `aria-expanded`, which a
      // textbox may not carry).
      domAttributes: {
        editor: readOnly
          ? { 'aria-label': DOCUMENT_TEXT }
          : { 'aria-label': DOCUMENT_TEXT, role: 'combobox', 'aria-expanded': 'false' },
      },
      dictionary: {
        ...en,
        placeholders: {
          ...en.placeholders,
          default: readOnly ? undefined : EMPTY_EDITABLE,
          emptyDocument: readOnly ? EMPTY_READ_ONLY : EMPTY_EDITABLE,
        },
      },
      collaboration: {
        provider: { awareness: session.awareness },
        fragment: session.doc.getXmlFragment(BLOCKNOTE_FRAGMENT),
        user,
        // the caret's colour from the person's id in my own theme (not the broadcast colour)
        renderCursor: (u) => renderCursor(u, resolvedTheme),
        showCursorLabels: 'activity',
      },
    }),
    // a new name, colour or theme recreates the editor (the Y.Doc and the connection stay)
    [session, readOnly, user.id, user.name, user.color, resolvedTheme],
  );

  const refuseFiles = (e: ClipboardEvent<HTMLDivElement> | DragEvent<HTMLDivElement>) => {
    const data = 'clipboardData' in e ? e.clipboardData : e.dataTransfer;
    if (!hasFiles(data)) return;
    e.preventDefault();
    e.stopPropagation();
    if (!readOnly) showToast(IMAGES_LATER);
  };

  return (
    <div
      data-testid="document-editor"
      data-readonly={readOnly ? 'true' : undefined}
      className="document-editor min-h-[50vh]"
      onPasteCapture={refuseFiles}
      onDropCapture={refuseFiles}
    >
      <BlockNoteView
        editor={editor}
        editable={!readOnly}
        theme={editorTheme}
        slashMenu={false}
        sideMenu={!readOnly}
        formattingToolbar={!readOnly}
        linkToolbar={!readOnly}
        tableHandles={!readOnly}
        filePanel={false}
        emojiPicker={false}
      >
        {!readOnly && (
          <SuggestionMenuController
            triggerCharacter="/"
            suggestionMenuComponent={SlashMenu}
            getItems={(query) =>
              Promise.resolve(
                filterSuggestionItems(
                  allowedSlashItems(getDefaultReactSlashMenuItems(editor)),
                  query,
                ),
              )
            }
          />
        )}
      </BlockNoteView>
    </div>
  );
}

/** A remote caret with its name label (BlockNote's markup and classes), coloured by the user id. */
function renderCursor(
  u: { id?: string; name: string; color: string },
  theme: ResolvedTheme,
): HTMLElement {
  const color = typeof u.id === 'string' && u.id ? memberColor(u.id, theme) : u.color;
  // the light palette is dark colours (white text), the dark palette light ones (black text)
  const ink = theme === 'light' ? 'white' : 'black';
  const base = document.createElement('span');
  base.classList.add('bn-collaboration-cursor__base');
  const caret = document.createElement('span');
  caret.setAttribute('contenteditable', 'false');
  caret.classList.add('bn-collaboration-cursor__caret');
  caret.style.backgroundColor = color;
  caret.style.color = ink;
  const label = document.createElement('span');
  label.classList.add('bn-collaboration-cursor__label');
  label.style.backgroundColor = color;
  label.style.color = ink;
  label.textContent = u.name;
  caret.append(label);
  base.append('\u2060', caret, '\u2060');
  return base;
}

/** The slash-menu items of an editor (the allowed block set, in order): for tests. */
export function slashItemTitles(e: Parameters<typeof getDefaultReactSlashMenuItems>[0]): string[] {
  return allowedSlashItems(getDefaultReactSlashMenuItems(e)).map((i) => i.title);
}
