import { SlidersHorizontal, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { BottomSheet } from './bottom-sheet.tsx';
import { Button, pillClass } from './button.tsx';

// The Filters of a list screen on narrow screens (2026-12-29, below 600 px, `useNarrow`): one
// "Filters · N" button (N = active filters), the active filters as removable chips under it (no row
// when none), and a bottom sheet with everything the wide header shows (sort and order, view, quick
// filters, the dropdowns), "Reset" and "Show N <items>". Each screen describes its controls; the
// chips come from that description.

export interface FilterChoice {
  value: string;
  label: string;
}

/** An active filter shown as a chip ("Overdue ✕", "Project: Move ✕"). */
export interface ActiveFilter {
  key: string;
  label: string;
  onRemove: () => void;
}

export type FilterSection =
  /** One of several (sort, order, view): a chip only when `defaultValue` is given and differs. */
  | {
      kind: 'choice';
      id: string;
      label: string;
      options: FilterChoice[];
      value: string;
      onChange: (value: string) => void;
      defaultValue?: string;
    }
  /** Any of several (Status, Assignee): one chip per selected value, ✕ removes that value. */
  | {
      kind: 'multi';
      id: string;
      label: string;
      options: FilterChoice[];
      selected: string[];
      onChange: (values: string[]) => void;
      /** Replaces the derived chips (a filter whose default is not "none selected"). */
      chips?: ActiveFilter[];
      empty?: ReactNode;
    }
  /** On/off pills (Overdue, Today, Assigned to me): a chip per pill that is on. */
  | {
      kind: 'toggles';
      id: string;
      label: string;
      items: {
        id: string;
        label: string;
        on: boolean;
        onChange: (on: boolean) => void;
        /** Shown on the pill ("Overdue · 3"), as on the wide header; not on the chip. */
        count?: number;
      }[];
    }
  /** Anything else (a date range, a search field, a whole panel) with its own chips. */
  | { kind: 'custom'; id: string; label: string; content: ReactNode; chips?: ActiveFilter[] };

/** The active filters of a description, in its order. */
export function activeFilters(sections: FilterSection[]): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  for (const s of sections) {
    if (s.kind === 'choice') {
      if (s.defaultValue === undefined || s.value === s.defaultValue) continue;
      const label = s.options.find((o) => o.value === s.value)?.label ?? s.value;
      const d = s.defaultValue;
      out.push({ key: s.id, label: `${s.label}: ${label}`, onRemove: () => s.onChange(d) });
    } else if (s.kind === 'multi') {
      if (s.chips) {
        out.push(...s.chips);
        continue;
      }
      for (const v of s.selected) {
        const label = s.options.find((o) => o.value === v)?.label ?? v;
        out.push({
          key: `${s.id}:${v}`,
          label: `${s.label}: ${label}`,
          onRemove: () => s.onChange(s.selected.filter((x) => x !== v)),
        });
      }
    } else if (s.kind === 'toggles') {
      for (const t of s.items)
        if (t.on)
          out.push({ key: `${s.id}:${t.id}`, label: t.label, onRemove: () => t.onChange(false) });
    } else if (s.chips) out.push(...s.chips);
  }
  return out;
}

const heading = 'mb-2 text-xs font-semibold tracking-wider text-muted uppercase';

function Section({ section }: { section: FilterSection }) {
  const id = useId();
  const pills = (children: ReactNode) => (
    <div role="group" aria-labelledby={id} className="flex flex-wrap gap-2">
      {children}
    </div>
  );
  let body: ReactNode;
  if (section.kind === 'choice')
    body = pills(
      section.options.map((o) => (
        <Button
          key={o.value}
          variant={null}
          size={null}
          type="button"
          aria-pressed={o.value === section.value}
          className={pillClass(o.value === section.value)}
          onClick={() => section.onChange(o.value)}
        >
          {o.label}
        </Button>
      )),
    );
  else if (section.kind === 'multi')
    body =
      section.options.length === 0 ? (
        <p className="text-sm text-muted">{section.empty}</p>
      ) : (
        pills(
          section.options.map((o) => {
            const on = section.selected.includes(o.value);
            return (
              <Button
                key={o.value}
                variant={null}
                size={null}
                type="button"
                aria-pressed={on}
                className={pillClass(on)}
                onClick={() =>
                  section.onChange(
                    on
                      ? section.selected.filter((v) => v !== o.value)
                      : [...section.selected, o.value],
                  )
                }
              >
                {o.label}
              </Button>
            );
          }),
        )
      );
  else if (section.kind === 'toggles')
    body = pills(
      section.items.map((t) => (
        <Button
          key={t.id}
          variant={null}
          size={null}
          type="button"
          aria-pressed={t.on}
          className={pillClass(t.on)}
          onClick={() => t.onChange(!t.on)}
        >
          {t.label}
          {t.count !== undefined && ` · ${t.count}`}
        </Button>
      )),
    );
  else body = section.content;
  return (
    <section aria-labelledby={id} className="px-4 py-3 max-[600px]:px-edge">
      <h3 id={id} className={heading}>
        {section.label}
      </h3>
      {body}
    </section>
  );
}

/**
 * The narrow-screen filters of a list: the "Filters" button (with the count of active filters),
 * the active chips and the bottom sheet. `resultLabel` is the sheet's confirm button ("Show 12
 * tasks", or "Show results" when the count is not known); `onReset` absent: no Reset.
 */
export function FilterBar({
  sections,
  onReset,
  resultLabel,
  className,
}: {
  sections: FilterSection[];
  onReset?: () => void;
  resultLabel: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const chips = activeFilters(sections);
  const label = chips.length > 0 ? `Filters · ${chips.length}` : 'Filters';
  return (
    <div className={className}>
      <BottomSheet
        open={open}
        onOpenChange={setOpen}
        title="Filters"
        titleClassName="text-[15px] text-ink"
        data-filter-sheet=""
        trigger={
          <Button variant="secondary" size="sm" aria-haspopup="dialog" aria-expanded={open}>
            <SlidersHorizontal aria-hidden="true" />
            {label}
          </Button>
        }
        footer={
          <div className="flex shrink-0 items-center gap-3 border-t border-border px-4 pt-3 pb-4 max-[600px]:px-edge max-[600px]:pb-edge">
            {onReset && (
              <Button variant="ghost" disabled={chips.length === 0} onClick={onReset}>
                Reset
              </Button>
            )}
            <Button className="ml-auto" onClick={() => setOpen(false)}>
              {resultLabel}
            </Button>
          </div>
        }
      >
        <div className="flex flex-col divide-y divide-border">
          {sections.map((s) => (
            <Section key={s.id} section={s} />
          ))}
        </div>
      </BottomSheet>
      {chips.length > 0 && (
        <ul aria-label="Active filters" className="mt-2 flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <li key={c.key}>
              <Button
                variant={null}
                size={null}
                type="button"
                aria-label={`Remove filter: ${c.label}`}
                className={pillClass(true)}
                onClick={c.onRemove}
              >
                {c.label}
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** "Show 12 tasks" when the whole result is loaded, else "Show results". */
export function showResults(
  count: number | undefined,
  nouns: [string, string],
  complete = true,
): string {
  if (count === undefined || !complete) return 'Show results';
  return `Show ${count} ${count === 1 ? nouns[0] : nouns[1]}`;
}
