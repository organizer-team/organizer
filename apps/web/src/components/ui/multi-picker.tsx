import { X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Checkbox, TextInput } from './field.tsx';

// The one multi-select field for projects or areas (decision 6, P13Escalate, P13EscalateOverflow):
// the picked ones as chips with ✕, the search input last; a checkbox list that stays open for several
// picks. Chips wrap up to three lines (~110 px), then the field scrolls inside; a chip is at most
// ~200 px wide with an ellipsis (the full name as its title and in the ✕ label); the list shows at
// most ~8 rows (~320 px) and scrolls, and opens above the field when there is no room below. Used by
// the escalate dialog's Areas and the link editors (LinkEditor).

export interface PickerOption {
  id: string;
  title: string;
  /** Shown before the title in the list (a kind mark). */
  icon?: ReactNode;
  /** Right of the title in the list ("Due 14 Mar", "Project"). */
  hint?: string;
  /** A group heading the option is listed under ("Projects", "Areas"); none: one flat list. */
  group?: string;
  disabled?: boolean;
}

/** The list's height (about eight rows) and the chips' (three lines). */
export const PICKER_LIST_MAX = 320;
export const PICKER_CHIPS_MAX = 110;

export function MultiPicker({
  label,
  options,
  selected,
  onToggle,
  placeholder = 'Search',
  alwaysOpen = false,
  loading = false,
  empty = 'Nothing found',
}: {
  /** The field's accessible name ("Areas"). */
  label: string;
  options: PickerOption[];
  /** The picked ids, in the chips' order. */
  selected: string[];
  onToggle: (id: string, on: boolean) => void;
  placeholder?: string;
  /** The list is always shown (inside a panel's link editor), not only while the field has focus. */
  alwaysOpen?: boolean;
  loading?: boolean;
  empty?: string;
}) {
  const inputId = useId();
  const listId = useId();
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const [q, setQ] = useState('');
  const [focused, setFocused] = useState(false);
  const [upward, setUpward] = useState(false);
  const open = alwaysOpen || focused;
  const picked = new Set(selected);
  const byId = new Map(options.map((o) => [o.id, o]));
  const chips = selected.flatMap((id) => {
    const o = byId.get(id);
    return o ? [o] : [];
  });
  const needle = q.trim().toLowerCase();
  const shown = options.filter((o) => needle === '' || o.title.toLowerCase().includes(needle));
  const groups = [...new Set(shown.map((o) => o.group ?? ''))];

  // open upward when the list would not fit below the field (and there is more room above)
  useLayoutEffect(() => {
    if (!open || alwaysOpen || !field.current) return;
    const r = field.current.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    setUpward(below < PICKER_LIST_MAX && r.top > below);
  }, [open, alwaysOpen]);

  const list = open && (
    <div
      id={listId}
      role="group"
      aria-label={`${label}: choose`}
      data-picker-list
      data-upward={upward || undefined}
      style={{ maxHeight: PICKER_LIST_MAX }}
      className="overflow-y-auto rounded-lg border border-border-strong bg-surface-raised p-1"
    >
      {shown.length === 0 ? (
        <p className="px-2 py-1.5 text-sm text-muted">{loading ? 'Loading…' : empty}</p>
      ) : (
        groups.map((g) => (
          <section key={g || 'all'} aria-label={g || undefined}>
            {g && <h3 className="px-2 pt-1 text-xs font-semibold text-muted uppercase">{g}</h3>}
            <ul>
              {shown
                .filter((o) => (o.group ?? '') === g)
                .map((o) => (
                  <li key={o.id}>
                    <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-2 text-sm hover:bg-surface">
                      <Checkbox
                        checked={picked.has(o.id)}
                        disabled={o.disabled}
                        onChange={() => onToggle(o.id, !picked.has(o.id))}
                      />
                      {o.icon}
                      <span className="min-w-0 flex-1 truncate" title={o.title}>
                        {o.title}
                      </span>
                      {o.hint && <span className="text-xs text-muted">{o.hint}</span>}
                    </label>
                  </li>
                ))}
            </ul>
          </section>
        ))
      )}
    </div>
  );

  return (
    <div
      ref={root}
      className="flex flex-col gap-1"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!root.current?.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && focused && !alwaysOpen) {
          e.stopPropagation();
          setFocused(false);
          (document.activeElement as HTMLElement | null)?.blur();
        }
      }}
    >
      {upward && list}
      <div
        ref={field}
        data-picker-field
        style={{ maxHeight: PICKER_CHIPS_MAX }}
        onClick={() => document.getElementById(inputId)?.focus()}
        className="flex min-h-10 flex-wrap items-center gap-1 overflow-y-auto rounded-[10px] border border-border-strong bg-surface-raised px-2 py-1.5 focus-within:outline-2 focus-within:outline-focus-ring"
      >
        {chips.map((c) => (
          <span
            key={c.id}
            title={c.title}
            className="inline-flex h-7 max-w-[200px] items-center gap-1 rounded-full bg-plum-soft pr-1 pl-2.5 text-[13px] text-on-plum-soft"
          >
            <span className="truncate">{c.title}</span>
            <button
              type="button"
              aria-label={`Remove ${c.title}`}
              disabled={c.disabled}
              onClick={(e) => {
                e.stopPropagation();
                onToggle(c.id, false);
              }}
              className="flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus-ring"
            >
              <X aria-hidden="true" className="size-3" />
            </button>
          </span>
        ))}
        <TextInput
          variant="bare"
          id={inputId}
          aria-label={label}
          aria-controls={open ? listId : undefined}
          value={q}
          placeholder={placeholder}
          onChange={(e) => setQ(e.target.value)}
          className="h-7 min-w-24 text-sm"
        />
      </div>
      {!upward && list}
    </div>
  );
}
