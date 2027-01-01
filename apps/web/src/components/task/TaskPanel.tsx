import { ActionMenu, ActionMenuItem } from '../ui/menus.tsx';
import { useItemMenu } from '../item/ItemMenu.tsx';
import { StaleKindRedirect } from '../item/KindSwitch.tsx';
import {
  TaskActionLogResponse,
  Task,
  type ItemLinksResponse,
  type TaskStatus,
} from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Clock, MoreHorizontal, Play, Repeat, Square } from 'lucide-react';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { documentPath } from '../../api/documents.ts';
import { useDocumentTitle } from '../../lib/document-title.ts';
import { useApi } from '../../api/context.tsx';
import { useAuthors } from '../../api/authors.ts';
import {
  isUndoable,
  useLastCompletion,
  useTaskCompletions,
  useUndoCompletion,
} from '../../api/completions.ts';
import { useMe, useSpaces } from '../../api/hooks.ts';
import { addedAgo, shortDateTime } from '../../lib/inbox-meta.ts';
import { entityKey, listKey } from '../../api/keys.ts';
import { conflictOf, useMembers } from '../../api/para.ts';
import {
  NEW_TASK,
  TITLE_MAX,
  isNotFound,
  refreshTask,
  useCreateTask,
  useResolveItem,
  useTask,
  useTaskLinks,
  type Owner,
} from '../../api/task.ts';
import {
  daysFromToday,
  formatDate,
  formatDateTime,
  formatTime24,
  formatWeekdayDate,
  todayLocal,
} from '../../lib/dates.ts';
import { markPending } from '../../lib/optimistic.ts';
import { describeRule } from '../../lib/repeat.ts';
import { useCanEdit } from '../../lib/role.ts';
import { showToast, showUpdateFailed } from '../../lib/toast.ts';
import { cn } from '../../lib/utils.ts';
import { AskDateDialog, statusLabels } from './AskDateDialog.tsx';
import { useUserName } from '../ContainerDialogs.tsx';
import { overdueLabel, showMovedToast } from './OverdueReschedule.tsx';
import { OpenInTrash } from '../storage/OpenInTrash.tsx';
import { homeLabel } from '../../api/storage.ts';
import { Button, segmentedGroup, segmentedItem } from '../ui/button.tsx';
import { Modal } from '../ui/dialog.tsx';
import {
  useCreateTaskTimeLog,
  useTaskTimeLogs,
  useUpdateTaskTimeLog,
} from '../../api/time-logs.ts';
import { formatDuration } from '../../lib/time-log-calc.ts';
import { formatTimerClock, useTaskTimer } from '../../lib/timer.ts';
import {
  TimeLogDialog,
  type TimeLogInitialValues,
  type TimeLogSubmitValues,
} from './TimeLogDialog.tsx';
import { FieldButton, TextArea, TitleArea } from '../ui/field.tsx';
import { DatePicker, type DateSource } from '../ui/date-picker.tsx';
import { FieldRow } from '../ui/field-row.tsx';
import { Select } from '../ui/select.tsx';
import { ConfirmDialog } from '../ui/confirm.tsx';
import { LinkEditor } from './LinkEditor.tsx';
import { Linkified } from './Linkified.tsx';
import { RepeatEditor, type RepeatResult } from './RepeatEditor.tsx';
import { AnchoredPopover } from '../ui/popover.tsx';
import { Sheet } from '../ui/sheet.tsx';
import { TaskHistory } from './TaskHistory.tsx';

// The task card (plan section 5, step 4; TK-01…TK-12, LK-*, LU-01…LU-06): one panel opened over the
// Tasks, project and area screens. Every field saves on its own (one PATCH with `baseVersion` each).

/** The sheet's view: the fields, the repeat or link editor, or the history. */
type Sub = 'main' | 'repeat' | 'links' | 'history';

export const DESCRIPTION_DEBOUNCE_MS = 1000;

type Patch = Partial<
  Pick<Task, 'title' | 'description' | 'status' | 'dueDate' | 'assigneeId' | 'repeatRule'>
> & { repeatMode?: Task['repeatMode']; repeatStart?: string; today?: string };

/**
 * The saver of one panel: PATCHes go out one after another (so `baseVersion` is the latest known),
 * each with its own fields; a 409 refetches (the answer's `current`) and shows "Updated by <name> —
 * your change was not applied"; live events for the task wait while one is in flight.
 */
function useTaskSaver(spaceId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  const nameOf = useUserName(spaceId);
  const undoCompletion = useUndoCompletion(spaceId);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const key = entityKey('task', id);

  const enqueue = <T,>(job: () => Promise<T>): Promise<T> => {
    const p = chain.current.then(job, job);
    chain.current = p.catch(() => undefined);
    return p;
  };

  const lists = () =>
    Promise.all([
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'tasks') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'projects') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'areas') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'counts') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'agenda') }),
      qc.invalidateQueries({ queryKey: listKey(spaceId, 'calendar') }),
      qc.invalidateQueries({
        predicate: (q) =>
          (q.queryKey[0] === 'project' || q.queryKey[0] === 'area') &&
          q.queryKey[2] === 'links' &&
          q.queryKey[3] === spaceId,
      }),
    ]);

  const failed = (e: unknown): null => {
    const c = conflictOf(e, Task);
    if (c) {
      qc.setQueryData(key, c.current);
      showToast(`Updated by ${nameOf(c.current.updatedBy)} — your change was not applied`, {
        tone: 'error',
      });
    } else showUpdateFailed();
    void qc.invalidateQueries({ queryKey: key, exact: true });
    return null;
  };

  /** Per field: the version our own last save of it produced (never a conflict with ourselves). */
  const own = useRef<Record<string, number>>({});

  /**
   * One field change. `baseVersion` (a text field's version at focus) absent: the latest cached
   * version. It is resolved when the queued job runs: the newer of the given one and the version our
   * own last save of the same field produced, so back-to-back saves of one field never conflict with
   * each other, while a change by someone else since the focus still does.
   */
  const save = (fields: Patch, baseVersion?: number): Promise<Task | null> =>
    enqueue(async () => {
      const current = qc.getQueryData<Task>(key);
      const names = Object.keys(fields).filter((f) => f !== 'today');
      const base =
        baseVersion === undefined
          ? current?.version
          : Math.max(baseVersion, ...names.map((f) => own.current[f] ?? 0));
      const unmark = markPending('task', id);
      try {
        const t = await api.request('PATCH', `/api/tasks/${id}`, {
          body: { baseVersion: base, ...fields },
          schema: Task,
        });
        for (const f of names) own.current[f] = t.version;
        qc.setQueryData(key, t);
        void lists();
        return t;
      } catch (e) {
        return failed(e);
      } finally {
        unmark();
      }
    });

  /** Done on a routine (`POST …/complete`). */
  const complete = (): Promise<Task | null> =>
    enqueue(async () => {
      const current = qc.getQueryData<Task>(key);
      if (!current) return null;
      const unmark = markPending('task', id);
      try {
        const r = await api.request('POST', `/api/tasks/${id}/complete`, {
          body: { baseVersion: current.version },
          schema: TaskActionLogResponse,
        });
        qc.setQueryData(key, r.task);
        void lists();
        showToast('Task completed', {
          action: {
            label: 'Undo',
            onClick: () => void undoCompletion(id, r.entry.id, r.task.version),
          },
        });
        return r.task;
      } catch (e) {
        return failed(e);
      } finally {
        unmark();
      }
    });

  /** Close period on a routine (`POST …/close-period`; mode Ask me with the chosen date). */
  const closePeriod = (nextDue?: string | null): Promise<Task | null> =>
    enqueue(async () => {
      const current = qc.getQueryData<Task>(key);
      if (!current) return null;
      const unmark = markPending('task', id);
      try {
        const r = await api.request('POST', `/api/tasks/${id}/close-period`, {
          body: {
            baseVersion: current.version,
            ...(nextDue !== undefined ? { nextDue } : {}),
          },
          schema: TaskActionLogResponse,
        });
        qc.setQueryData(key, r.task);
        void lists();
        showToast('Period closed', {
          action: {
            label: 'Undo',
            onClick: () => void undoCompletion(id, r.entry.id, r.task.version),
          },
        });
        return r.task;
      } catch (e) {
        return failed(e);
      } finally {
        unmark();
      }
    });

  return { save, complete, closePeriod };
}

interface Versioned {
  version: number;
}

/** "today, 15:30", "yesterday, 15:30", else "Thu 8 Jan, 15:30" (device zone). */
export function lastDoneWhen(instant: string, now = new Date()): string {
  const days = daysFromToday(todayLocal(new Date(instant)), now);
  if (days === 0) return `today, ${formatTime24(instant)}`;
  if (days === -1) return `yesterday, ${formatTime24(instant)}`;
  return shortDateTime(instant);
}

/**
 * The routine's "Last done …" line under Repeat: when and by whom, with "Undo" while that completion
 * can be undone (`onUndo` given: an editor), else the hint "Changed since; use History".
 */
export function LastDoneLine({
  completedAt,
  by,
  undoable,
  onUndo,
  pending = false,
}: {
  completedAt: string;
  by: string;
  undoable: boolean;
  onUndo?: () => void;
  pending?: boolean;
}) {
  return (
    <p
      data-testid="last-done"
      className="mt-1 flex flex-wrap items-center gap-x-2 pl-[124px] text-sm"
    >
      <span>
        Last done {lastDoneWhen(completedAt)} by {by}
      </span>
      {onUndo &&
        (undoable ? (
          <Button variant="link" size="inline" disabled={pending} onClick={onUndo}>
            Undo
          </Button>
        ) : (
          <span className="text-xs text-muted">Changed since; use History</span>
        ))}
    </p>
  );
}

/** `LastDoneLine` of a routine from `completions?limit=1`; nothing before the first completion. */
function LastDone({
  task,
  spaceId,
  readOnly,
  nameOf,
}: {
  task: Task;
  spaceId: string;
  readOnly: boolean;
  nameOf: (id: string) => string;
}) {
  const last = useLastCompletion(task.id);
  const undoCompletion = useUndoCompletion(spaceId);
  const [pending, setPending] = useState(false);
  const c = last.data;
  if (!c) return null;
  return (
    <LastDoneLine
      completedAt={c.occurredAt}
      by={c.userId === null ? 'Deleted user' : nameOf(c.userId)}
      undoable={isUndoable(task, c)}
      pending={pending}
      onUndo={
        readOnly
          ? undefined
          : () => {
              setPending(true);
              void undoCompletion(task.id, c.id, task.version).finally(() => setPending(false));
            }
      }
    />
  );
}

/** The "Changed by <name>" hint of a field whose value changed elsewhere while it had focus. */
export function ChangedHint({ text }: { text: string | null }) {
  if (!text) return null;
  return <p className="text-xs text-muted">{text}</p>;
}

export const DISCARD_TEXT = 'Discard unsaved text?';

/**
 * Closing a panel while a field shows "Not saved" (`NotSaved`, marked `data-not-saved`) asks first;
 * Cancel keeps the panel open. Returns the guarded close and the dialog to render.
 */
export function useDiscardGuard(
  panel: { readonly current: HTMLElement | null },
  onClose: () => void,
) {
  const [asking, setAsking] = useState(false);
  const requestClose = () => {
    if (panel.current?.querySelector('[data-not-saved]')) setAsking(true);
    else onClose();
  };
  const dialog = (
    <ConfirmDialog
      open={asking}
      title={DISCARD_TEXT}
      description="A change could not be saved. If you close the panel now, the typed text is lost."
      confirmLabel="Discard"
      destructive
      onConfirm={() => {
        setAsking(false);
        onClose();
      }}
      onCancel={() => setAsking(false)}
    />
  );
  return { requestClose, dialog };
}

/**
 * "Not saved — Retry" and "Use theirs" under a field whose save failed or conflicted (TK-06 c6,
 * EV-02): the typed text stays in the field until the user picks one.
 */
export function NotSaved({
  what,
  onRetry,
  onUseTheirs,
}: {
  what: string;
  onRetry: () => void;
  onUseTheirs: () => void;
}) {
  return (
    <div
      role="alert"
      data-not-saved=""
      className="flex flex-wrap items-center gap-2 text-xs text-danger"
    >
      <span>Not saved —</span>
      <Button
        variant="secondary"
        size="sm"
        aria-label={`Retry saving the ${what}`}
        onClick={onRetry}
      >
        Retry
      </Button>
      <Button
        variant="ghost"
        size="sm"
        aria-label={`Use theirs for the ${what}`}
        onClick={onUseTheirs}
      >
        Use theirs
      </Button>
    </div>
  );
}

/**
 * Title: saved on blur or Enter, Esc reverts; required, at most 200. While focused, a new value from
 * the server (live update) does not replace the text; on blur the fresh value is shown with a hint.
 * A refused save (`onSave` resolves null: conflict or error) keeps the typed title with "Not saved —
 * Retry" (saved again over the latest version) and "Use theirs" (the server's title).
 */
export function TitleField({
  task,
  readOnly,
  onSave,
  changedBy,
  autoFocus,
  placeholder = 'Task title',
  initialDraft,
  onDraft,
  id = 'task-title',
  maxLength = TITLE_MAX,
  className = 'text-2xl leading-tight font-semibold',
}: {
  task: Pick<Task, 'title' | 'version'>;
  /** The field's id (the task and event sheets: `task-title`). */
  id?: string;
  maxLength?: number;
  /** The title's type (the sheets: 24 px semibold; a project or area page: the page title). */
  className?: string;
  placeholder?: string;
  readOnly: boolean;
  onSave: (title: string, baseVersion: number) => Promise<unknown> | void;
  changedBy: () => string;
  autoFocus?: boolean;
  /** A new object's title typed elsewhere (the Inbox capture): shown and saved like an edit. */
  initialDraft?: string;
  /** The text in the field as the user types it (a new object's panel saves it on close). */
  onDraft?: (text: string) => void;
}) {
  const [focused, setFocused] = useState(false);
  const [seed, setSeed] = useState(initialDraft || undefined);
  /** The title on its way to the server: shown until the save settles. */
  const [pending, setPending] = useState<string | null>(null);
  const [draft, setDraft] = useState(task.title);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  /** A title the server refused: kept (shown) until Retry, Use theirs or a new edit. */
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const at = useRef({ value: task.title, version: task.version, skip: false });
  const shown = focused ? draft : (unsaved ?? pending ?? seed ?? task.title);

  const send = (t: string, version: number) => {
    setPending(t);
    setUnsaved(null);
    void Promise.resolve(onSave(t, version))
      .then((r) => {
        if (r === null) setUnsaved(t);
      })
      .finally(() => setPending(null));
  };

  const commit = () => {
    setFocused(false);
    if (at.current.skip) {
      at.current.skip = false;
      return;
    }
    const t = draft.trim();
    if (t === '') {
      setError('A title is required');
      return;
    }
    setError(null);
    if (t !== at.current.value) send(t, at.current.version);
    else if (unsaved !== null) return;
    else if (task.title !== at.current.value) setHint(`Changed by ${changedBy()}`);
  };

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="sr-only">
        Title
      </label>
      <TitleArea
        variant="inline"
        id={id}
        value={shown}
        readOnly={readOnly}
        maxLength={maxLength}
        autoFocus={autoFocus}
        placeholder={placeholder}
        aria-invalid={error !== null}
        onFocus={() => {
          // a refused title stays in the field and is the baseline: a plain focus and blur sends
          // nothing; an edit saves over the latest version (or Retry)
          const value = unsaved ?? pending ?? task.title;
          setFocused(true);
          setDraft(seed ?? value);
          setSeed(undefined);
          setHint(null);
          at.current = { value, version: task.version, skip: false };
        }}
        onValue={(text) => {
          setDraft(text);
          onDraft?.(text);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          } else if (e.key === 'Escape' && draft !== (unsaved ?? task.title)) {
            // something to revert: Esc reverts (a second Esc closes the panel)
            e.preventDefault();
            e.stopPropagation();
            at.current.skip = true;
            setDraft(unsaved ?? task.title);
            onDraft?.(unsaved ?? task.title);
            setError(null);
            e.currentTarget.blur();
          }
        }}
        onBlur={commit}
        className={className}
      />
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      {unsaved !== null && !focused && (
        <NotSaved
          what="title"
          onRetry={() => send(unsaved, task.version)}
          onUseTheirs={() => setUnsaved(null)}
        />
      )}
      <ChangedHint text={hint} />
    </div>
  );
}

/**
 * Description: plain text, line breaks kept, URLs shown as links when not editing; saved 1 s after the
 * last keystroke and on blur, with "Saving…" / "Saved". Focus protects the text like the title. A
 * refused save (conflict or error) keeps the typed text with "Not saved — Retry" (saved over the
 * latest version) and "Use theirs" (the server's text); automatic saves wait until then.
 */
export function DescriptionField({
  task,
  readOnly,
  onSave,
  changedBy,
  latest,
  debounce = true,
}: {
  task: Pick<Task, 'description' | 'version'>;
  readOnly: boolean;
  onSave: (description: string, baseVersion: number) => Promise<Versioned | null>;
  changedBy: () => string;
  /** The object as cached now (after a refused save: the fresh value). */
  latest: () => (Versioned & { description: string }) | undefined;
  /** False: saved on blur only (no save 1 s after the last keystroke). */
  debounce?: boolean;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(task.description);
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [hint, setHint] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const at = useRef({ value: task.description, saved: task.description, version: task.version });
  const ref = useRef<HTMLTextAreaElement>(null);
  /** The text on its way to the server: shown (not the old value) until the save settles. */
  const [pending, setPending] = useState<string | null>(null);
  /** The server refused the last save: the typed text stays until Retry or Use theirs. */
  const [unsaved, setUnsaved] = useState(false);
  const unsavedRef = useRef(false);
  const draftRef = useRef(draft);
  const saveRef = useRef(onSave);
  useEffect(() => {
    draftRef.current = draft;
    saveRef.current = onSave;
  });

  useEffect(() => {
    if (editing) ref.current?.focus();
  }, [editing]);
  // Closing the panel (Esc, Back, another task) unmounts the field without a blur: unsaved text
  // goes out now (the saver's queue outlives the field).
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (draftRef.current !== at.current.saved)
        void saveRef.current(draftRef.current, at.current.version);
    },
    [],
  );

  const markUnsaved = (on: boolean) => {
    unsavedRef.current = on;
    setUnsaved(on);
  };

  const flush = async (text: string, force = false) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    // after a refused save only Retry sends again (no automatic saves over a stale version)
    if (unsavedRef.current && !force) return;
    if (text === at.current.saved && !force) return;
    at.current.saved = text;
    markUnsaved(false);
    setState('saving');
    setPending(text);
    const t = await onSave(text, at.current.version);
    setPending(null);
    if (t) {
      at.current.version = t.version;
      setState('saved');
    } else {
      // not applied (conflict or error): the typed text stays, marked "Not saved"
      setState('idle');
      markUnsaved(true);
      setDraft(text);
      draftRef.current = text;
    }
  };

  /** Retry: the field's text over the latest version the server gave. */
  const retry = () => {
    const fresh = latest();
    if (fresh) at.current.version = fresh.version;
    void flush(draftRef.current, true);
  };
  /** Use theirs: the server's text replaces the typed one. */
  const useTheirs = () => {
    const fresh = latest();
    const value = fresh?.description ?? task.description;
    at.current = { value, saved: value, version: fresh?.version ?? task.version };
    markUnsaved(false);
    setDraft(value);
    draftRef.current = value;
  };

  const shownText = unsaved ? draft : (pending ?? task.description);
  const start = () => {
    if (readOnly) return;
    setDraft(shownText);
    setHint(null);
    if (!unsavedRef.current)
      at.current = { value: shownText, saved: shownText, version: task.version };
    setEditing(true);
  };
  const notSaved = unsaved && pending === null && (
    <NotSaved what="description" onRetry={retry} onUseTheirs={useTheirs} />
  );

  if (readOnly || (!editing && shownText !== '')) {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-muted">Description</span>
          {!readOnly && (
            <Button variant="ghost" size="sm" onClick={start}>
              Edit description
            </Button>
          )}
        </div>
        {shownText === '' ? (
          <p className="text-sm text-muted">No description.</p>
        ) : (
          <p
            data-testid="task-description"
            className="text-sm break-words whitespace-pre-wrap text-ink"
            onClick={(e) => {
              if (!(e.target instanceof HTMLAnchorElement)) start();
            }}
          >
            <Linkified text={shownText} />
          </p>
        )}
        <SaveState state={state} />
        {notSaved}
        <ChangedHint text={hint} />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted">
        Description
      </label>
      <TextArea
        id={id}
        ref={ref}
        rows={5}
        maxLength={10000}
        value={editing ? draft : shownText}
        placeholder="Add a description"
        onFocus={() => {
          if (!editing) start();
        }}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          if (timer.current) clearTimeout(timer.current);
          if (debounce) timer.current = setTimeout(() => void flush(text), DESCRIPTION_DEBOUNCE_MS);
        }}
        onBlur={() => {
          const text = draft;
          const untouched = text === at.current.value;
          void flush(text);
          setEditing(false);
          if (untouched && !unsavedRef.current && task.description !== at.current.value)
            setHint(`Changed by ${changedBy()}`);
        }}
      />
      <SaveState state={state} />
      {notSaved}
      <ChangedHint text={hint} />
    </div>
  );
}

export function SaveState({ state }: { state: 'idle' | 'saving' | 'saved' }) {
  return (
    <p aria-live="polite" className="h-4 text-xs text-muted">
      {state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : ''}
    </p>
  );
}

export function Row({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <FieldRow label={label} htmlFor={htmlFor}>
      {children}
    </FieldRow>
  );
}

const unavailableText = {
  no_access: 'You don’t have access to this item',
  trashed: 'This item is in the trash',
  gone: 'This item no longer exists',
} as const;

/** Not found, no access or in Trash (ON-05 texts) instead of the fields. */
export function Unavailable({ id }: { id: string }) {
  const resolve = useResolveItem(id, true);
  if (resolve.isPending)
    return (
      <p aria-busy="true" className="text-sm text-muted">
        Loading…
      </p>
    );
  const s = resolve.data;
  const text =
    s === 'no_access'
      ? unavailableText.no_access
      : s === 'trashed'
        ? unavailableText.trashed
        : unavailableText.gone;
  return (
    <div className="flex flex-col items-center gap-3 py-6 text-center">
      <p className="text-ink">{text}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {s === 'trashed' && <OpenInTrash id={id} />}
        <Button asChild>
          <Link to="/">Go to my spaces</Link>
        </Button>
      </div>
    </div>
  );
}

/**
 * The sheet's footer (TaskDetail.dc.html): "Created 12 Dec by Anna · edited 5 min ago" (the edit part
 * only after a change).
 */
export function createdLine(
  task: Pick<Task, 'createdAt' | 'createdBy' | 'updatedAt' | 'version'>,
  name: (id: string) => string,
  now = new Date(),
): string {
  const day = formatDate(todayLocal(new Date(task.createdAt)), now);
  const by = task.createdBy ? ` by ${name(task.createdBy)}` : '';
  const edited = task.version > 1 ? ` · edited ${addedAgo(task.updatedAt, now)}` : '';
  return `Created ${day}${by}${edited}`;
}

export function formatStamp(at: string): string {
  return formatDateTime(at);
}

export interface TaskPanelProps {
  spaceId: string;
  taskId: string;
  /** Project or area page: a task created from an empty panel is linked to it. */
  owner?: Owner;
  /** Pre-filled due date when creating a new task (e.g. Agenda's + button). */
  defaultDueDate?: string;
  /** The close button, Esc and a click on the scrim. */
  onClose: () => void;
  /** The empty panel created its task. */
  onCreated?: (id: string) => void;
  /** The task left the screen (archived, deleted). */
  onRemoved?: () => void;
  /** The Inbox panel's type tabs, above the fields (capture-classify PR 12). */
  inboxTop?: ReactNode;
  /** The Inbox panel's Ready footer. */
  inboxFooter?: ReactNode;
}

/**
 * The task card: an overlay sheet over the screen (full width below 768 px). Esc closes it (Esc in
 * the title reverts first, Esc in the repeat or link popover closes the popover); focus moves into it
 * on open and stays inside (Tab trap).
 */
export function TaskPanel(props: TaskPanelProps) {
  const { taskId, onClose } = props;
  const titleTaskQ = useTask(taskId === NEW_TASK ? '' : taskId);
  useDocumentTitle(
    taskId === NEW_TASK
      ? 'New task'
      : titleTaskQ.data
        ? titleTaskQ.data.title.trim() || 'Untitled'
        : undefined,
    { level: 'panel' },
  );
  const ref = useRef<HTMLElement>(null);
  const { requestClose, dialog } = useDiscardGuard(ref, onClose);
  // the editor view belongs to one task: a swap starts on the fields again
  const [view, setView] = useState<{ id: string; sub: Sub }>({
    id: taskId,
    sub: 'main',
  });
  const sub = view.id === taskId ? view.sub : 'main';
  const setSub = (s: Sub) => setView({ id: taskId, sub: s });

  useEffect(() => {
    // focus into the panel on open and on a swap (the empty panel focuses its title itself)
    if (taskId !== NEW_TASK) ref.current?.focus();
  }, [taskId]);

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, escapeIsOurs: boolean) => {
    if (e.key !== 'Escape' || (e.defaultPrevented && !escapeIsOurs)) return;
    // keys from dialogs rendered in a portal (the date picker) are theirs
    if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) return;
    e.preventDefault();
    if (sub !== 'main') setSub('main');
    else requestClose();
  };

  const location = useLocation();
  return (
    <Sheet
      panelFields
      // about the filled panel's height (591 px at 1440 px), so loading does not make it jump
      minHeightClass="min-h-[min(560px,calc(100dvh-3rem))]"
      label="Task details"
      sheetRef={ref}
      onRequestClose={requestClose}
      onKeyDown={onKeyDown}
      top={props.inboxTop}
      footer={props.inboxFooter}
      closeLabel="Close task"
      header={
        <>
          {taskId === NEW_TASK ? (
            <span className="flex-1">Task</span>
          ) : (
            <TaskBreadcrumb taskId={taskId} />
          )}
          {taskId !== NEW_TASK && (
            <>
              <Button variant="secondary" size="sm" asChild>
                <Link
                  to={documentPath(props.spaceId, taskId)}
                  state={{ from: { path: location.pathname, label: 'Tasks' } }}
                >
                  Open
                </Link>
              </Button>
              <Button
                variant="secondary"
                size="sm"
                aria-pressed={sub === 'history'}
                onClick={() => setSub(sub === 'history' ? 'main' : 'history')}
              >
                History
              </Button>
              <TaskHeaderMenu spaceId={props.spaceId} taskId={taskId} onRemoved={props.onRemoved} />
            </>
          )}
        </>
      }
    >
      {taskId === NEW_TASK ? (
        <NewTaskBody {...props} />
      ) : (
        <TaskBody key={taskId} {...props} sub={sub} setSub={setSub} />
      )}
      {dialog}
    </Sheet>
  );
}

/**
 * The sheet header's breadcrumb (TaskDetail.dc.html): the space, then the task's home (Inbox or
 * Resources) and its folders, root first.
 */
export function TaskBreadcrumb({ taskId }: { taskId: string }) {
  const taskQ = useTask(taskId);
  const linksQ = useTaskLinks(taskId, taskQ.data !== undefined);
  const spaces = useSpaces();
  const space = spaces.data?.find((x) => x.id === taskQ.data?.spaceId);
  const home = linksQ.data?.home;
  const parts = [
    ...(space ? [space.name] : []),
    ...(home ? [homeLabel(home.type)] : []),
    ...(home?.folderPath.map((f) => f.title) ?? []),
  ];
  return (
    <nav
      aria-label="Task location"
      className="min-w-0 flex-1 truncate text-sm font-normal text-muted"
    >
      {parts.length > 0 ? parts.join(' / ') : 'Task'}
    </nav>
  );
}

/** The `...` overflow menu placed in the top-right of the task panel header (#45). */
function TaskHeaderMenu({
  spaceId: urlSpaceId,
  taskId,
  onRemoved,
}: {
  spaceId: string;
  taskId: string;
  onRemoved?: () => void;
}) {
  const api = useApi();
  const qc = useQueryClient();
  const taskQ = useTask(taskId);
  const task = taskQ.data;
  const spaceId = task?.spaceId ?? urlSpaceId;
  const canEdit = useCanEdit(spaceId);
  const itemMenu = useItemMenu(spaceId);

  if (!task) return null;
  const archived = task.archivedAt !== null;
  const readOnly = !canEdit || archived;

  return (
    <>
      {itemMenu.dialog}
      <TaskActions
        title={task.title}
        canEdit={canEdit}
        archived={archived}
        extra={itemMenu.items(
          {
            type: 'task',
            id: task.id,
            title: task.title,
            version: task.version,
            home: task.home,
            folderId: task.folderId,
          },
          // hidden for viewers and archived tasks (CC-05 c5); in the Inbox its tabs change the type
          { canEdit: !readOnly, dueDate: task.dueDate, changeType: task.home !== 'inbox' },
        )}
        onUnarchive={() => {
          api
            .request('POST', `/api/tasks/${task.id}/unarchive`, { schema: Task })
            .then((t) => {
              qc.setQueryData(entityKey('task', task.id), t);
              showToast('Task unarchived');
            })
            .catch(() => showUpdateFailed())
            .finally(() => void refreshTask(qc, spaceId, task.id));
        }}
        onCopy={() => {
          const url = `${window.location.origin}/s/${spaceId}/tasks/${task.id}`;
          void navigator.clipboard
            ?.writeText(url)
            .then(() => showToast('Link copied'))
            .catch(() => showUpdateFailed());
        }}
        onArchive={() => {
          api
            .request('POST', `/api/tasks/${task.id}/archive`, {
              body: { baseVersion: task.version },
              schema: Task,
            })
            .then(() => {
              onRemoved?.();
              showToast('Task archived', {
                action: {
                  label: 'Undo',
                  onClick: () => {
                    api
                      .request('POST', `/api/tasks/${task.id}/unarchive`, { schema: Task })
                      .catch(() => showUpdateFailed())
                      .finally(() => void refreshTask(qc, spaceId, task.id));
                  },
                },
              });
            })
            .catch(() => showUpdateFailed())
            .finally(() => void refreshTask(qc, spaceId, task.id));
        }}
        onDelete={() => {
          api
            .request('DELETE', `/api/tasks/${task.id}`)
            .then(() => {
              onRemoved?.();
              showToast('Task moved to Trash', {
                action: {
                  label: 'Undo',
                  onClick: () => {
                    api
                      .request('POST', `/api/tasks/${task.id}/restore`, {
                        body: {},
                        schema: Task,
                      })
                      .catch(() => showUpdateFailed())
                      .finally(() => void refreshTask(qc, spaceId, task.id));
                  },
                },
              });
            })
            .catch(() => showUpdateFailed())
            .finally(() => void refreshTask(qc, spaceId, task.id));
        }}
      />
    </>
  );
}

/** Global Add → Task: an empty panel; the task is created when a title is entered. */
function NewTaskBody({ spaceId, owner, defaultDueDate, onCreated }: TaskPanelProps) {
  const create = useCreateTask(spaceId);
  const [dueDate, setDueDate] = useState(defaultDueDate ?? '');
  const dueId = useId();
  // closed while the create was in flight: the task exists, but the panel does not reopen
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <div className="flex flex-col gap-3">
      <TitleField
        task={{ title: '', version: 1 }}
        readOnly={create.isPending}
        autoFocus
        changedBy={() => ''}
        onSave={(title) =>
          create.mutate(
            {
              title,
              ...(dueDate ? { dueDate } : {}),
              ...(owner ? { linkTo: [owner] } : {}),
            },
            {
              onSuccess: (t) => {
                if (alive.current) onCreated?.(t.id);
              },
            },
          )
        }
      />
      {defaultDueDate !== undefined && (
        <Row label="Due date" htmlFor={dueId}>
          <DatePicker
            id={dueId}
            value={dueDate}
            disabled={create.isPending}
            onValueChange={setDueDate}
          />
        </Row>
      )}
      <p className="text-sm text-muted">
        {create.isPending ? 'Creating…' : 'Enter a title to create the task.'}
      </p>
    </div>
  );
}

function TaskBody({
  spaceId: urlSpaceId,
  taskId,
  sub,
  setSub,
}: TaskPanelProps & {
  sub: Sub;
  setSub: (s: Sub) => void;
}) {
  const qc = useQueryClient();
  const taskQ = useTask(taskId);
  // the task's own space decides the role and what to refresh (a link may name another space)
  const spaceId = taskQ.data?.spaceId ?? urlSpaceId;
  const linksQ = useTaskLinks(taskId, taskQ.data !== undefined);
  const members = useMembers(spaceId);
  const canEdit = useCanEdit(spaceId);
  const nameOf = useUserName(spaceId);
  const author = useAuthors(spaceId);
  const me = useMe();
  const { save, complete, closePeriod } = useTaskSaver(spaceId, taskId);
  const timer = useTaskTimer(taskId);
  const createTimeLog = useCreateTaskTimeLog(spaceId, taskId);
  const updateTimeLog = useUpdateTaskTimeLog(spaceId, taskId);
  const timeLogsQ = useTaskTimeLogs(taskId);
  const completionsQ = useTaskCompletions(taskId);
  const [inProgressPrompt, setInProgressPrompt] = useState(false);
  const [timeLogModal, setTimeLogModal] = useState<{
    mode: 'create' | 'complete';
    initial?: TimeLogInitialValues;
  } | null>(null);
  const [asking, setAsking] = useState(false);
  // the "overdue" button opens the Due field's date choices (a new request each tap)
  const [dueOpen, setDueOpen] = useState(0);
  const ids = { status: useId(), due: useId(), assignee: useId() };
  const repeatAnchor = useRef<HTMLButtonElement>(null);
  const linksAnchor = useRef<HTMLDivElement>(null);
  // the "Add link" / "Edit links" button inside the chips (focus returns there)
  const linksEdit = useRef<HTMLElement | null>(null);
  useEffect(() => {
    linksEdit.current = linksAnchor.current?.querySelector<HTMLElement>('[data-link-edit]') ?? null;
  });

  if (taskQ.isPending)
    return (
      <p aria-busy="true" className="text-sm text-muted">
        Loading…
      </p>
    );
  // also when a copy is cached: trashed or lost meanwhile (a refetch after a live event) is not editable
  if (taskQ.isError && isNotFound(taskQ.error))
    // an old task URL of an item that has another kind now redirects (CC-06)
    return <StaleKindRedirect id={taskId} own="task" fallback={<Unavailable id={taskId} />} />;
  if (taskQ.isError && !taskQ.data) {
    return (
      <div className="flex flex-col items-center gap-3 py-6 text-center">
        <p>Couldn’t load the task.</p>
        <Button variant="secondary" onClick={() => void taskQ.refetch()}>
          Retry
        </Button>
      </div>
    );
  }
  const task = taskQ.data;
  const archived = task.archivedAt !== null;
  const readOnly = !canEdit || archived;
  const changedBy = () =>
    nameOf(qc.getQueryData<Task>(entityKey('task', taskId))?.updatedBy ?? null);

  const onStatus = (status: TaskStatus) => {
    if (status === task.status) return;
    if (status === 'done') {
      if (task.repeatRule) {
        if (task.repeatMode === 'ask') setAsking(true);
        else void complete();
        return;
      }
      const snap = timer.running ? timer.snapshot() : null;
      const initial: TimeLogInitialValues | undefined = snap
        ? {
            startedAt: snap.startedAt,
            endedAt: snap.endedAt,
            durationSeconds: snap.durationSeconds,
          }
        : undefined;
      setTimeLogModal({ mode: 'complete', initial });
      return;
    }
    void save({ status });
    if (status === 'in_progress' && !timer.running) {
      setInProgressPrompt(true);
    }
  };

  const handleStopTimer = () => {
    const res = timer.stop();
    if (!res) return;
    setTimeLogModal({
      mode: 'create',
      initial: {
        startedAt: res.startedAt,
        endedAt: res.endedAt,
        durationSeconds: res.durationSeconds,
      },
    });
  };

  const handleTimeLogSave = async (values: TimeLogSubmitValues) => {
    await createTimeLog.mutateAsync({
      startedAt: values.startedAt,
      endedAt: values.endedAt,
      note: values.note,
      ...(values.completionId !== undefined ? { completionId: values.completionId } : {}),
    });
    if (timeLogModal?.mode === 'complete') {
      timer.clear();
      await save({ status: 'done' });
    }
    setTimeLogModal(null);
  };

  const handleTimeLogSkip = async () => {
    timer.clear();
    await save({ status: 'done' });
    setTimeLogModal(null);
  };

  // a date chosen in the picker (a quick choice or a day) saves with "Moved to … · Undo"; a typed
  // one saves quietly like the other fields
  const saveDue = async (next: string | null, source: DateSource) => {
    const prev = task.dueDate;
    const t = await save({ dueDate: next });
    if (t && source !== 'typed')
      showMovedToast(next, () => void save({ dueDate: prev }, t.version));
  };

  const memberList = members.data ?? [];
  const formerAssignee =
    task.assigneeId !== null && !memberList.some((m) => m.userId === task.assigneeId);

  if (sub === 'history')
    return <TaskHistory task={task} canRestore={!readOnly} onBack={() => setSub('main')} />;

  return (
    <>
      {archived && (
        <p className="rounded-md bg-surface px-3 py-2 text-sm text-muted">
          This task is archived and read only.
        </p>
      )}
      {!canEdit && (
        <p className="rounded-md bg-surface px-3 py-2 text-sm text-muted">
          Viewers can’t make changes in this space.
        </p>
      )}
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <TitleField
            task={task}
            readOnly={readOnly}
            changedBy={changedBy}
            onSave={(title, base) => save({ title }, base)}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <Row label="Status">
          <div role="group" aria-label="Status" className={segmentedGroup}>
            {(['todo', 'in_progress', 'done'] as TaskStatus[]).map((s) => (
              <Button
                key={s}
                type="button"
                variant={null}
                size={null}
                disabled={readOnly}
                aria-pressed={task.status === s}
                className={segmentedItem(task.status === s)}
                onClick={() => onStatus(s)}
              >
                {statusLabels[s]}
              </Button>
            ))}
          </div>
        </Row>
        <Row label="Due" htmlFor={ids.due}>
          {/* TaskDetail.dc.html shows "Thu 18 Dec": the date field stays (labelled, typed into, its
              calendar), its own text hidden under that text until it has the focus */}
          <div className="flex items-center gap-2">
            <DatePicker
              id={ids.due}
              className="min-w-0 flex-1"
              value={task.dueDate ?? ''}
              disabled={readOnly}
              quick
              openRequest={dueOpen}
              onValueChange={(v, source) => void saveDue(v === '' ? null : v, source)}
              inputClassName="text-transparent focus:text-ink"
              overlay={
                <span
                  aria-hidden="true"
                  data-testid="due-text"
                  className={cn(
                    'pointer-events-none absolute inset-y-0 left-0 flex items-center text-sm peer-focus:hidden',
                    task.dueDate === null
                      ? 'text-muted'
                      : !task.done && task.dueDate < todayLocal()
                        ? 'font-semibold text-danger'
                        : 'text-ink',
                  )}
                >
                  {task.dueDate === null ? 'No date' : formatWeekdayDate(task.dueDate)}
                </span>
              }
            />
            {!task.done &&
              task.dueDate !== null &&
              task.dueDate < todayLocal() &&
              (readOnly ? (
                <span className="shrink-0 text-sm font-semibold text-danger">overdue</span>
              ) : (
                <Button
                  variant={null}
                  size="inline"
                  type="button"
                  data-overdue-button=""
                  aria-label={overdueLabel(task.dueDate)}
                  onClick={() => setDueOpen((n) => n + 1)}
                  className="shrink-0 rounded-sm font-semibold text-danger underline-offset-2 hover:underline"
                >
                  overdue
                </Button>
              ))}
          </div>
        </Row>
        <Row label="Assignee" htmlFor={ids.assignee}>
          <Select
            id={ids.assignee}
            value={task.assigneeId ?? ''}
            disabled={readOnly}
            onValueChange={(v) => void save({ assigneeId: v === '' ? null : v })}
            options={[
              { value: '', label: 'Unassigned' },
              ...(formerAssignee ? [{ value: task.assigneeId ?? '', label: 'Former member' }] : []),
              ...memberList.map((m) => ({ value: m.userId, label: m.name })),
            ]}
          />
        </Row>
        <div className="relative">
          <Row label="Repeat">
            {readOnly ? (
              <span className="flex min-h-10 items-center gap-2 text-sm">
                {task.repeatRule && <Repeat aria-hidden="true" className="size-4 text-muted" />}
                {describeRule(task.repeatRule)}
              </span>
            ) : (
              <FieldButton
                ref={repeatAnchor}
                icon={<Repeat />}
                placeholder={!task.repeatRule}
                aria-label={`Repeat: ${describeRule(task.repeatRule)}`}
                aria-haspopup="dialog"
                aria-expanded={sub === 'repeat'}
                onClick={() => setSub(sub === 'repeat' ? 'main' : 'repeat')}
              >
                {describeRule(task.repeatRule)}
              </FieldButton>
            )}
          </Row>
          {sub === 'repeat' && !readOnly && (
            <AnchoredPopover label="Repeat" anchor={repeatAnchor} onClose={() => setSub('main')}>
              <RepeatEditor
                popover
                task={task}
                existingStart={task.repeatStart}
                onBack={() => setSub('main')}
                onDone={(r: RepeatResult) => {
                  setSub('main');
                  if (r.repeatRule === undefined && r.repeatMode === task.repeatMode) return;
                  void save(r.repeatRule === undefined ? r : { ...r, today: todayLocal() });
                }}
              />
            </AnchoredPopover>
          )}
          {(task.repeatRule !== null || task.completionsCount > 0) && (
            <LastDone
              task={task}
              spaceId={spaceId}
              readOnly={readOnly}
              nameOf={(id) => (id === me.data?.id ? 'you' : author(id).name)}
            />
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2 sm:pl-[calc(6rem+12px)]">
            <Button variant="secondary" size="sm" asChild>
              <Link to={`/s/${spaceId}/tasks/${taskId}/logs`}>
                <Clock aria-hidden="true" />
                Logs
              </Link>
            </Button>
            {(task.completionsCount > 0 || (timeLogsQ.data?.stats.totalSeconds ?? 0) > 0) && (
              <span className="text-xs text-muted" data-testid="task-tracking-summary">
                {task.completionsCount > 0 && (
                  <>
                    {task.completionsCount}{' '}
                    {task.completionsCount === 1 ? 'completion' : 'completions'}
                  </>
                )}
                {task.completionsCount > 0 &&
                  (timeLogsQ.data?.stats.totalSeconds ?? 0) > 0 &&
                  ' · '}
                {(timeLogsQ.data?.stats.totalSeconds ?? 0) > 0 && (
                  <>{formatDuration(timeLogsQ.data!.stats.totalSeconds)} tracked</>
                )}
              </span>
            )}
            {!readOnly && task.status !== 'done' && !timer.running && (
              <Button variant="secondary" size="sm" onClick={() => timer.start()}>
                <Play aria-hidden="true" />
                Start
              </Button>
            )}
            {timer.running && (
              <div className="flex items-center gap-2">
                <span
                  aria-live="off"
                  data-testid="task-timer-clock"
                  className="font-mono text-sm font-medium text-ink"
                >
                  {formatTimerClock(timer.elapsedSeconds)}
                </span>
                <Button variant="danger" size="sm" onClick={handleStopTimer}>
                  <Square aria-hidden="true" />
                  Stop
                </Button>
              </div>
            )}
          </div>
        </div>
        <div className="relative" ref={linksAnchor}>
          <Row label="Linked to">
            <LinkChips
              spaceId={spaceId}
              links={linksQ.data}
              onEdit={readOnly ? undefined : () => setSub(sub === 'links' ? 'main' : 'links')}
            />
          </Row>
          {sub === 'links' && !readOnly && (
            <AnchoredPopover
              label="Link to project or area"
              anchor={linksEdit}
              onClose={() => setSub('main')}
            >
              <LinkEditor
                popover
                spaceId={spaceId}
                taskId={taskId}
                links={linksQ.data}
                onBack={() => setSub('main')}
              />
            </AnchoredPopover>
          )}
        </div>
      </div>

      <DescriptionField
        task={task}
        readOnly={readOnly}
        changedBy={changedBy}
        latest={() => qc.getQueryData<Task>(entityKey('task', taskId))}
        onSave={(description, base) => save({ description }, base)}
      />

      {((completionsQ.data?.entries.length ?? 0) > 0 ||
        (timeLogsQ.data?.entries.some((e) => e.kind === 'time') ?? false)) && (
        <section
          aria-label="Completions and time logs"
          className="flex flex-col gap-3 border-t border-border-card pt-3"
        >
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
            Completions &amp; time logs
          </h3>
          {(() => {
            const completions = (completionsQ.data?.entries ?? []).filter(
              (c) => c.voidedAt === null,
            );
            const logs = (timeLogsQ.data?.entries ?? []).filter((e) => e.kind === 'time');
            const unlinkedLogs = logs.filter((l) => l.completionId === null);
            return (
              <div className="flex flex-col gap-3">
                {unlinkedLogs.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium text-muted">Work in progress (unlinked)</p>
                    <ul className="flex flex-col gap-1">
                      {unlinkedLogs.map((log) => (
                        <li
                          key={log.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-card bg-surface px-2.5 py-1.5 text-xs"
                        >
                          <span className="text-ink">
                            <strong>{formatDuration(log.durationSeconds ?? 0)}</strong>
                            {log.note ? ` · ${log.note}` : ''}
                          </span>
                          {!readOnly && completions.length > 0 && (
                            <Select
                              aria-label="Link time log to completion"
                              value=""
                              onValueChange={(value) => {
                                if (!value) return;
                                void updateTimeLog.mutateAsync({
                                  logId: log.id,
                                  body: { completionId: value },
                                });
                              }}
                              options={[
                                { value: '', label: 'Link to completion…' },
                                ...completions.map((c) => ({
                                  value: c.id,
                                  label: shortDateTime(c.occurredAt),
                                })),
                              ]}
                            />
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {completions.length > 0 && (
                  <ul className="flex flex-col gap-2">
                    {completions.map((c) => {
                      const linked = logs.filter((l) => l.completionId === c.id);
                      const completionDuration = linked.reduce(
                        (sum, l) => sum + (l.durationSeconds ?? 0),
                        0,
                      );
                      return (
                        <li
                          key={c.id}
                          className="flex flex-col gap-1.5 rounded-md border border-border-card bg-surface px-2.5 py-2 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-ink">
                              Completed {shortDateTime(c.occurredAt)}
                            </span>
                            {completionDuration > 0 && (
                              <span className="text-muted">
                                {formatDuration(completionDuration)}
                              </span>
                            )}
                          </div>
                          {linked.length > 0 && (
                            <ul className="flex flex-col gap-1 pl-2">
                              {linked.map((log) => (
                                <li
                                  key={log.id}
                                  className="flex flex-wrap items-center justify-between gap-2 text-muted"
                                >
                                  <span>
                                    {formatDuration(log.durationSeconds ?? 0)}
                                    {log.note ? ` · ${log.note}` : ''}
                                  </span>
                                  {!readOnly && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() =>
                                        void updateTimeLog.mutateAsync({
                                          logId: log.id,
                                          body: { completionId: null },
                                        })
                                      }
                                    >
                                      Unlink
                                    </Button>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })()}
        </section>
      )}

      <p className="text-xs text-muted">
        {createdLine(task, (id) => (id === me.data?.id ? 'you' : author(id).name))}
      </p>

      <AskDateDialog
        task={asking ? task : null}
        onClose={() => setAsking(false)}
        onConfirm={(nextDueDate) => {
          setAsking(false);
          void closePeriod(nextDueDate);
        }}
      />

      <Modal
        open={inProgressPrompt}
        onOpenChange={(o) => {
          if (!o) setInProgressPrompt(false);
        }}
        title="Start tracking time now?"
      >
        <p className="text-sm text-muted">
          You moved this task to In progress. Start a live timer to track your session?
        </p>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => setInProgressPrompt(false)}>
            Not now
          </Button>
          <Button
            onClick={() => {
              timer.start();
              setInProgressPrompt(false);
            }}
          >
            Start timer
          </Button>
        </div>
      </Modal>

      <TimeLogDialog
        open={timeLogModal !== null}
        mode={timeLogModal?.mode ?? 'create'}
        initial={timeLogModal?.initial}
        completions={(completionsQ.data?.entries ?? []).filter((c) => c.voidedAt === null)}
        busy={createTimeLog.isPending}
        onSave={handleTimeLogSave}
        onSkip={timeLogModal?.mode === 'complete' ? handleTimeLogSkip : undefined}
        onClose={() => setTimeLogModal(null)}
      />
    </>
  );
}

export function LinkChips({
  spaceId,
  links,
  onEdit,
  prefix = 'icon',
}: {
  spaceId: string;
  links: ItemLinksResponse | undefined;
  onEdit?: () => void;
  /** `icon`: "▸ Project", "◆ Area" (TaskDetail.dc.html); `word`: "Project · X" (Editor.dc.html). */
  prefix?: 'icon' | 'word';
}) {
  const all = [...(links?.projects ?? []), ...(links?.areas ?? [])];
  const label = (l: (typeof all)[number]) =>
    prefix === 'word' ? (
      `${l.type === 'project' ? 'Project' : 'Area'} · ${l.title}`
    ) : (
      <>
        <span aria-hidden="true">{l.type === 'project' ? '▸ ' : '◆ '}</span>
        {l.title}
      </>
    );
  return (
    <ul className="flex flex-wrap items-center gap-1.5">
      {all.map((l) => (
        <li key={l.linkId}>
          <Link
            to={`/s/${spaceId}/${l.type === 'project' ? 'projects' : 'areas'}/${l.id}`}
            className={cn(
              'rounded-md px-2 py-0.5 text-xs hover:underline',
              l.type === 'project'
                ? 'bg-primary-soft text-on-primary-soft'
                : 'bg-plum-soft text-on-plum-soft',
              l.archived && 'opacity-70',
            )}
          >
            {label(l)}
          </Link>
        </li>
      ))}
      {all.length === 0 && !onEdit && <li className="text-sm text-muted">None</li>}
      {onEdit && (
        <li>
          <Button
            variant="chip"
            size="chip"
            type="button"
            data-link-edit=""
            aria-haspopup="dialog"
            aria-label={all.length === 0 ? 'Add link' : 'Edit link'}
            onClick={onEdit}
          >
            <span aria-hidden="true">+ </span>Link
          </Button>
        </li>
      )}
    </ul>
  );
}

/**
 * The panel's menu: Copy link for everyone; editors and owners also Archive (Unarchive on an archived
 * task) and Delete.
 */
export function TaskActions({
  title,
  canEdit,
  archived,
  onArchive,
  onUnarchive,
  onDelete,
  onCopy,
  extra,
}: {
  title: string;
  canEdit: boolean;
  archived: boolean;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
  onCopy: () => void;
  /** Change type › and Create project / area from this… (`useItemMenu`, PR 13). */
  extra?: ReactNode;
}) {
  return (
    <ActionMenu
      label={`Actions for ${title}`}
      className="min-w-36"
      trigger={
        <Button variant="ghost" size="icon" aria-label={`Actions for ${title}`}>
          <MoreHorizontal aria-hidden="true" />
        </Button>
      }
    >
      {/* Change type ›, Create project / area from this… first (P13ChangeType) */}
      {extra}
      <ActionMenuItem onSelect={onCopy}>Copy link</ActionMenuItem>
      {canEdit && (
        <ActionMenuItem onSelect={archived ? onUnarchive : onArchive}>
          {archived ? 'Unarchive' : 'Archive'}
        </ActionMenuItem>
      )}
      {canEdit && (
        <ActionMenuItem danger onSelect={onDelete}>
          Delete
        </ActionMenuItem>
      )}
    </ActionMenu>
  );
}
