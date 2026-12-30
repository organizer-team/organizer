import type { ItemType } from '@organizer/shared';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, Folder as FolderIcon, Library } from 'lucide-react';
import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { kindNoun } from '../../api/inbox.ts';
import { flattenTree, titleOf, useFolders, type ItemRef } from '../../api/storage.ts';
import { cn } from '../../lib/utils.ts';
import { MENU_COLLISION_PADDING } from '../ui/menus.tsx';
import { KindIcon, kindLabels } from '../storage/pickers.tsx';
import { Button } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';
import { Checkbox, TextArea, TextInput } from '../ui/field.tsx';

// The Inbox's classify controls (docs/mockups/inbox, capture-classify PR 12): Type ▾ (CCSetType),
// the batch Type menu (CCBatchType), Ready / Ready ▾ (CCInbox, CCSend), the place picker (CCSend),
// File all ready (CCReadyAll) and the Capture dialog (CCCapture). Dialogs are centred, not draggable.

/** The kinds the Type menu offers, in the mockup's order, with its key and hint. */
export const TYPE_OPTIONS: { kind: ItemType; key: string; hint: string }[] = [
  {
    kind: 'task',
    key: 'T',
    hint: 'Adds status, due date and assignee; keeps title and description',
  },
  {
    kind: 'event',
    key: 'E',
    hint: 'All-day today unless you pick a date; keeps title and description',
  },
  { kind: 'document', key: 'D', hint: 'Opens a full-page editor; keeps title and description' },
  {
    kind: 'inbox',
    key: 'I',
    hint: 'Back to a plain entry without a type; keeps title and description',
  },
];

/** The Ready button's tooltip per kind (CCInbox). */
export const readyHint = (type: ItemType) =>
  type === 'inbox'
    ? 'Choose a type first'
    : type === 'document'
      ? 'Choose a place in Resources'
      : `Moves it to ${type === 'task' ? 'Tasks' : 'the Calendar'}`;

/** Row buttons: Type grows to fit the chosen kind (at least 88 px), Ready fixed 96 px. */
const typeButton = 'h-9 min-w-[88px] shrink-0 gap-1 px-2 text-[13px] text-ink';
const typeButtonUnset = 'border-dashed text-muted';
const readyButton = 'h-9 w-[96px] shrink-0 gap-1 px-0 text-[13px]';
/**
 * Ready of an inbox entry (no type yet): clearly disabled in every theme, a muted surface with a
 * dashed border and muted text instead of the filled primary (2026-12-29).
 */
export const READY_UNTYPED =
  'border border-dashed border-border-strong bg-surface font-medium text-muted disabled:pointer-events-auto disabled:cursor-not-allowed disabled:opacity-100';
const menuItem =
  'flex cursor-pointer items-start gap-2.5 rounded-lg px-2 py-1.5 text-sm outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60 data-[highlighted]:bg-plum-soft';
const menuContent =
  'z-50 w-72 rounded-[14px] border border-border-strong bg-surface-raised p-1.5 text-ink shadow-lg';

function TypeMenuItems({
  options,
  onPick,
}: {
  options: { kind: ItemType; key?: string; hint: string; disabled?: boolean; current?: boolean }[];
  onPick: (kind: ItemType) => void;
}) {
  return (
    <>
      {options.map((o) => (
        <Menu.Item
          key={o.kind}
          disabled={o.disabled}
          aria-keyshortcuts={o.key}
          className={menuItem}
          onSelect={() => onPick(o.kind)}
        >
          <KindIcon kind={o.kind} tile />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="font-medium">
              {kindLabels[o.kind]}
              {o.key && <span className="font-normal text-muted"> · {o.key}</span>}
            </span>
            <span className="text-xs text-muted">{o.hint}</span>
          </span>
          {o.current && (
            <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-primary" />
          )}
        </Menu.Item>
      ))}
    </>
  );
}

/** A letter key picks the option with that key while the menu is open. */
const letterKeys =
  (options: { kind: ItemType; key?: string; disabled?: boolean }[], pick: (k: ItemType) => void) =>
  (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const o = options.find((x) => x.key === e.key.toUpperCase() && !x.disabled);
    if (!o) return;
    e.preventDefault();
    pick(o.kind);
  };

/**
 * "Type ▾" of a row (CCSetType): Task, Event, Document (the current kind disabled), and "Inbox
 * entry" for an item that has another type. The item stays in the Inbox.
 */
export function TypeMenu({
  type,
  title,
  disabled,
  onPick,
  className,
}: {
  type: ItemType;
  title: string;
  disabled?: boolean;
  onPick: (kind: ItemType) => void;
  /** Overrides the fixed 88 px (the narrow row's half width). */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const options = TYPE_OPTIONS.filter((o) => o.kind !== 'inbox' || type !== 'inbox').map((o) => ({
    ...o,
    disabled: o.kind === type,
    current: o.kind === type,
  }));
  const pick = (k: ItemType) => {
    setOpen(false);
    onPick(k);
  };
  const typed = type !== 'inbox';
  return (
    <Menu.Root open={open} onOpenChange={setOpen}>
      <Menu.Trigger asChild>
        <Button
          variant="secondary"
          size={null}
          aria-label={typed ? `Type: ${kindLabels[type]}, change` : `Type of ${title}`}
          data-typed={typed || undefined}
          disabled={disabled}
          className={cn(typeButton, !typed && typeButtonUnset, className)}
        >
          {typed ? (
            <>
              <KindIcon kind={type} />
              <span className="truncate">{kindLabels[type]}</span>
            </>
          ) : (
            'Type'
          )}
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0" />
        </Button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align="end"
          collisionPadding={MENU_COLLISION_PADDING}
          aria-label="Type"
          aria-labelledby={undefined}
          onKeyDown={letterKeys(options, pick)}
          className={menuContent}
        >
          <Menu.Label className="px-2 py-1 text-xs text-muted">
            Type · stays in the Inbox
          </Menu.Label>
          <TypeMenuItems options={options} onPick={pick} />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/** The hint of one kind in the batch Type menu: "2 become tasks · 1 is already a task". */
export function batchTypeHint(kind: ItemType, types: ItemType[]): string {
  const already = types.filter((t) => t === kind).length;
  const become = types.length - already;
  const noun = kindNoun[kind];
  const parts: string[] = [];
  if (become > 0)
    parts.push(
      `${become} ${become === 1 ? 'becomes' : 'become'} ${become === 1 ? noun.a : noun.many}`,
    );
  if (already > 0)
    parts.push(
      `${already} ${already === 1 ? 'is already' : 'are already'} ${already === 1 ? noun.a : noun.many}`,
    );
  return parts.filter(Boolean).join(' · ');
}

/** The selection bar's Type (CCBatchType): one kind for every selected item, mixed kinds allowed. */
export function BatchTypeMenu({
  types,
  disabled,
  onPick,
  trigger,
}: {
  types: ItemType[];
  disabled?: boolean;
  onPick: (kind: ItemType) => void;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const options = TYPE_OPTIONS.map((o) => ({
    kind: o.kind,
    hint: batchTypeHint(o.kind, types),
    disabled: types.every((t) => t === o.kind),
  }));
  const pick = (k: ItemType) => {
    setOpen(false);
    onPick(k);
  };
  const n = types.length;
  return (
    <Menu.Root open={open && !disabled} onOpenChange={setOpen}>
      <Menu.Trigger asChild disabled={disabled}>
        {trigger}
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          side="top"
          align="start"
          collisionPadding={MENU_COLLISION_PADDING}
          aria-label={`Type for ${n} ${n === 1 ? 'item' : 'items'}`}
          aria-labelledby={undefined}
          className={menuContent}
        >
          <Menu.Label className="px-2 py-1 text-xs text-muted">
            Type for {n} {n === 1 ? 'item' : 'items'} · they stay in the Inbox
          </Menu.Label>
          <TypeMenuItems options={options} onPick={pick} />
          <p className="px-2 pt-1 pb-0.5 text-xs text-muted">
            Each item keeps what it had: earlier values come back, new ones are carried over.
          </p>
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

/**
 * Ready of a row (CCInbox): a task or an event files at once; a document opens the place picker
 * (Ready ▾); an inbox entry is disabled ("Choose a type first").
 */
export function ReadyButton({
  type,
  title,
  onReady,
  onChoosePlace,
  className,
  disabled,
}: {
  disabled?: boolean;
  type: ItemType;
  title: string;
  onReady: () => void;
  onChoosePlace: () => void;
  className?: string;
}) {
  const menu = type === 'document' || type === 'inbox';
  const hintId = useId();
  const untyped = type === 'inbox';
  return (
    <>
      <Button
        variant={untyped ? null : 'primary'}
        size={null}
        disabled={untyped || disabled}
        title={readyHint(type)}
        aria-label={`Ready: ${title}`}
        aria-haspopup={type === 'document' ? 'dialog' : undefined}
        aria-describedby={untyped ? hintId : undefined}
        data-untyped={untyped || undefined}
        className={cn(readyButton, untyped && READY_UNTYPED, className)}
        onClick={type === 'document' ? onChoosePlace : onReady}
      >
        Ready
        {menu && <ChevronDown aria-hidden="true" className="size-3.5" />}
      </Button>
      {untyped && (
        <span id={hintId} hidden>
          {readyHint(type)}
        </span>
      )}
    </>
  );
}

const optionClass =
  'flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus-ring aria-pressed:bg-plum-soft';

/**
 * The place picker of Ready ▾ (CCSend): the Resources root (default) and the folder tree with a
 * search; the confirm button files there.
 */
export function PlacePickerDialog({
  open,
  spaceId,
  title,
  initial = null,
  confirmLabel = (place) => `Move to ${place}`,
  onPick,
  onClose,
}: {
  open: boolean;
  spaceId: string;
  title: string;
  initial?: string | null;
  confirmLabel?: (place: string) => string;
  onPick: (folderId: string | null, folderTitle: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const folders = useFolders(spaceId, open);
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<string | null | undefined>(undefined);
  const all = flattenTree(folders.data ?? []);
  const byId = new Map(all.map(({ folder }) => [folder.id, folder]));
  const needle = q.trim().toLowerCase();
  const rows = all.filter(({ folder }) => folder.title.toLowerCase().includes(needle));
  const current = chosen === undefined ? initial : chosen;
  const currentTitle = current ? (byId.get(current)?.title ?? 'Resources') : 'Resources';
  const close = () => {
    setQ('');
    setChosen(undefined);
    onClose();
  };
  return (
    <Modal open={open} onOpenChange={(o) => !o && close()} title={title}>
      <label htmlFor={id} className="sr-only">
        Find a folder
      </label>
      <TextInput
        id={id}
        value={q}
        placeholder="Find a folder"
        onChange={(e) => setQ(e.target.value)}
      />
      <ul aria-label="Folders" className="flex max-h-72 flex-col overflow-y-auto">
        {needle === '' && (
          <li>
            {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
            <button
              type="button"
              aria-pressed={current === null}
              className={optionClass}
              onClick={() => setChosen(null)}
            >
              <Library aria-hidden="true" className="size-4 text-muted" />
              <span className="flex-1">Resources</span>
              <span className="text-xs text-muted">root</span>
            </button>
          </li>
        )}
        {rows.map(({ folder, depth }) => {
          const parent = folder.parentId ? byId.get(folder.parentId) : undefined;
          return (
            <li key={folder.id}>
              {/* eslint-disable-next-line no-restricted-syntax -- raw button: row target */}
              <button
                type="button"
                aria-pressed={current === folder.id}
                className={optionClass}
                style={{ paddingLeft: `${0.5 + (needle === '' ? depth : 0) * 1.25}rem` }}
                onClick={() => setChosen(folder.id)}
              >
                <FolderIcon aria-hidden="true" className="size-4 text-muted" />
                <span className="flex-1">{folder.title}</span>
                {parent && <span className="text-xs text-muted">in {parent.title}</span>}
              </button>
            </li>
          );
        })}
        {folders.isPending && (
          <li aria-busy="true" className="px-2 py-1.5 text-sm text-muted">
            Loading…
          </li>
        )}
        {folders.isSuccess && rows.length === 0 && needle !== '' && (
          <li className="px-2 py-1.5 text-sm text-muted">No folder matches.</li>
        )}
      </ul>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button
          onClick={() => {
            const f = current ?? null;
            close();
            onPick(f, currentTitle);
          }}
        >
          {confirmLabel(currentTitle)}
        </Button>
      </div>
    </Modal>
  );
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * "File all ready" with documents (CCReadyAll): tasks → Tasks, events → Calendar, documents to one
 * place for all ("Same place for all", default on) or a place per document; entries without a type
 * stay. `onFile` gets each document's folder (null: the Resources root).
 */
export function ReadyAllDialog({
  open,
  spaceId,
  items,
  untyped,
  onFile,
  onClose,
}: {
  open: boolean;
  spaceId: string;
  items: ItemRef[];
  /** Entries without a type (they stay in the Inbox). */
  untyped: number;
  onFile: (folders: Record<string, string | null>) => void;
  onClose: () => void;
}) {
  const sameId = useId();
  const folders = useFolders(spaceId, open);
  const names = new Map((folders.data ?? []).map((f) => [f.id, f.title]));
  const [same, setSame] = useState(true);
  const [shared, setShared] = useState<string | null>(null);
  const [each, setEach] = useState<Record<string, string | null>>({});
  /** The picker open for: 'all' or a document id. */
  const [picking, setPicking] = useState<string | null>(null);
  const tasks = items.filter((i) => i.type === 'task').length;
  const events = items.filter((i) => i.type === 'event').length;
  const docs = items.filter((i) => i.type === 'document');
  const placeName = (f: string | null) => (f ? (names.get(f) ?? 'Folder') : 'Resources');
  const n = items.length;
  const placeButton = (label: string, value: string | null, key: string) => (
    <Button
      variant="secondary"
      size="sm"
      aria-haspopup="dialog"
      aria-label={`${label}: ${placeName(value)}`}
      onClick={() => setPicking(key)}
    >
      {placeName(value)}
      <ChevronDown aria-hidden="true" className="size-3.5" />
    </Button>
  );
  return (
    <>
      <Modal
        open={open && picking === null}
        onOpenChange={(o) => !o && onClose()}
        title={`File ${count(n, 'ready item', 'ready items')}`}
        description={`Tasks and events go to their home. Choose where the documents go.${
          untyped > 0
            ? ` ${count(untyped, 'entry', 'entries')} without a type ${untyped === 1 ? 'stays' : 'stay'} in the Inbox.`
            : ''
        }`}
      >
        <div className="flex flex-col gap-1 rounded-lg border border-border p-3 text-sm">
          {tasks > 0 && (
            <div className="flex justify-between">
              <span>{count(tasks, 'task', 'tasks')}</span>
              <span className="text-muted">→ Tasks</span>
            </div>
          )}
          {events > 0 && (
            <div className="flex justify-between">
              <span>{count(events, 'event', 'events')}</span>
              <span className="text-muted">→ Calendar</span>
            </div>
          )}
        </div>
        {docs.length > 0 && (
          <div className="flex flex-col gap-2 rounded-lg border border-border p-3 text-sm">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium">{count(docs.length, 'document', 'documents')}</span>
              <label htmlFor={sameId} className="flex items-center gap-2">
                <Checkbox id={sameId} checked={same} onChange={(e) => setSame(e.target.checked)} />
                Same place for all
              </label>
            </div>
            {same ? (
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-muted">
                  {docs.map((d) => titleOf(d.title, d.type)).join(', ')}
                </span>
                {placeButton('Place for all documents', shared, 'all')}
              </div>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {docs.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate">{titleOf(d.title, d.type)}</span>
                    {placeButton(
                      `Place for ${titleOf(d.title, d.type)}`,
                      each[d.id] ?? shared,
                      d.id,
                    )}
                  </li>
                ))}
              </ul>
            )}
            {same && (
              <span className="text-xs text-muted">
                Untick to choose a place for each document.
              </span>
            )}
          </div>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              onFile(
                Object.fromEntries(docs.map((d) => [d.id, same ? shared : (each[d.id] ?? shared)])),
              )
            }
          >
            File {count(n, 'item', 'items')}
          </Button>
        </div>
      </Modal>
      <PlacePickerDialog
        open={open && picking !== null}
        spaceId={spaceId}
        title={
          picking === 'all'
            ? 'Where do the documents go?'
            : `Where does “${titleOf(docs.find((d) => d.id === picking)?.title ?? '', 'document')}” go?`
        }
        initial={picking === 'all' ? shared : picking ? (each[picking] ?? shared) : null}
        confirmLabel={(p) => `Choose ${p}`}
        onClose={() => setPicking(null)}
        onPick={(f) => {
          if (picking === 'all') setShared(f);
          else if (picking) setEach((old) => ({ ...old, [picking]: f }));
        }}
      />
    </>
  );
}

/** The plain-text limit of an inbox entry (code points). */
export const TEXT_MAX = 10000;
export const textLength = (s: string) => Array.from(s).length;

/**
 * New → Capture (CCCapture, shortcut N): Title and optional Text; Enter in the title (or Ctrl/Cmd+
 * Enter anywhere) saves a neutral entry in this space's Inbox.
 */
export function CaptureDialog({
  open,
  spaceName,
  saving,
  onSave,
  onClose,
}: {
  open: boolean;
  spaceName: string;
  saving?: boolean;
  /** Resolves when saved (the fields are cleared then); a rejection keeps what was typed. */
  onSave: (v: { title: string; text: string }) => Promise<unknown> | void;
  onClose: () => void;
}) {
  const titleId = useId();
  const textId = useId();
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const empty = title.trim() === '' && text.trim() === '';
  const close = () => {
    setTitle('');
    setText('');
    onClose();
  };
  const save = () => {
    if (empty || saving) return;
    void Promise.resolve(onSave({ title: title.trim(), text })).then(
      () => {
        setTitle('');
        setText('');
      },
      () => undefined,
    );
  };
  return (
    <Modal
      open={open}
      onOpenChange={(o) => !o && close()}
      title="Capture"
      description={`to Inbox · ${spaceName}`}
    >
      <div
        className="flex flex-col gap-3"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            save();
          }
        }}
      >
        <label htmlFor={titleId} className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Title</span>
          <TextInput
            id={titleId}
            autoFocus
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                save();
              }
            }}
          />
        </label>
        <label htmlFor={textId} className="flex flex-col gap-1 text-sm">
          <span className="font-medium">
            Text <span className="font-normal text-muted">· optional</span>
          </span>
          <TextArea
            id={textId}
            rows={4}
            value={text}
            placeholder="Anything else worth keeping"
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {textLength(text) > TEXT_MAX && (
          <p className="text-xs text-danger">At most 10 000 characters</p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="mr-auto text-xs text-muted">
          No type needed · choose it later in the Inbox
        </span>
        <Button variant="ghost" onClick={close}>
          Cancel
        </Button>
        <Button disabled={empty || saving || textLength(text) > TEXT_MAX} onClick={save}>
          Save · Enter
        </Button>
      </div>
    </Modal>
  );
}
