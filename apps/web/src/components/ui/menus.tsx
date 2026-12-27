import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';
import { buttonVariants } from './button.tsx';

// The mockups' menu buttons (Tasks.dc.html): "Sort: Due date ▾" and the filter dropdowns
// "Status ▾", "Assignee ▾", "Project ▾".

const content =
  'z-50 max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] min-w-48 overflow-y-auto rounded-lg border border-border bg-surface-raised p-1 text-ink shadow-lg';
const item =
  'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface';
const label = 'px-2 pt-1.5 pb-1 text-[11px] font-semibold tracking-wider text-muted uppercase';

function Mark({ on }: { on: boolean }) {
  return (
    <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center">
      {on && <Check className="size-4" />}
    </span>
  );
}

/**
 * The sort button "Sort: Due date ▾": a menu with the sort options and, when the sort has one, the
 * direction (two radio items).
 */
export function SortMenu<S extends string>({
  sorts,
  labels,
  value,
  onSort,
  direction,
}: {
  sorts: readonly S[];
  labels: Record<S, string>;
  value: S;
  onSort: (s: S) => void;
  /** Absent: the sort has no direction (manual order). */
  direction?: {
    value: 'asc' | 'desc';
    labels: Record<'asc' | 'desc', string>;
    onChange: (o: 'asc' | 'desc') => void;
  };
}) {
  return (
    <Menu.Root>
      <Menu.Trigger
        className={cn(buttonVariants({ variant: 'secondary', size: 'sm' }), 'font-normal')}
        aria-label={`Sort: ${labels[value]}`}
      >
        Sort: {labels[value]}
        <ChevronDown aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="start" className={content}>
          <Menu.Label className={label}>Sort by</Menu.Label>
          <Menu.RadioGroup value={value} onValueChange={(v) => onSort(v as S)}>
            {sorts.map((s) => (
              <Menu.RadioItem key={s} value={s} className={item}>
                <Mark on={s === value} />
                {labels[s]}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          {direction && (
            <>
              <Menu.Separator className="my-1 h-px bg-border" />
              <Menu.Label className={label}>Order</Menu.Label>
              <Menu.RadioGroup
                value={direction.value}
                onValueChange={(v) => direction.onChange(v as 'asc' | 'desc')}
              >
                {(['asc', 'desc'] as const).map((o) => (
                  <Menu.RadioItem key={o} value={o} className={item}>
                    <Mark on={o === direction.value} />
                    {direction.labels[o]}
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface FilterOption {
  value: string;
  label: string;
}

/** The filter button's classes: outlined; with a selection, the primary tint. */
function filterTrigger(active: boolean): string {
  return cn(
    'inline-flex h-[34px] items-center gap-1.5 rounded-lg border px-3 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring [&_svg]:size-3.5',
    active
      ? 'border-primary bg-primary-soft font-medium text-on-primary-soft'
      : 'border-border-card bg-surface-raised text-muted hover:border-border-strong',
  );
}

/**
 * A filter dropdown ("Status ▾"): multi-select (checkbox items; the menu stays open) or single-select
 * (radio items). The button shows the selection ("Status: In progress"); `summary` overrides it.
 */
export function FilterMenu({
  name,
  options,
  selected,
  onChange,
  multiple = false,
  summary,
  empty,
}: {
  name: string;
  options: FilterOption[];
  selected: string[];
  onChange: (values: string[]) => void;
  multiple?: boolean;
  /** The button's text after "Name: " (default: the selected labels, or "N selected"). */
  summary?: string | null;
  /** Shown when there are no options. */
  empty?: ReactNode;
}) {
  const chosen = options.filter((o) => selected.includes(o.value));
  const text =
    summary !== undefined
      ? summary
      : chosen.length === 0
        ? null
        : chosen.length <= 2
          ? chosen.map((o) => o.label).join(', ')
          : `${chosen.length} selected`;
  return (
    <Menu.Root>
      <Menu.Trigger
        className={filterTrigger(text !== null)}
        aria-label={text === null ? name : `${name}: ${text}`}
      >
        <span className="max-w-[14rem] truncate">{text === null ? name : `${name}: ${text}`}</span>
        <ChevronDown aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content align="start" className={content}>
          {options.length === 0 && <p className="px-2 py-1.5 text-sm text-muted">{empty}</p>}
          {multiple ? (
            options.map((o) => {
              const on = selected.includes(o.value);
              return (
                <Menu.CheckboxItem
                  key={o.value}
                  checked={on}
                  className={item}
                  onSelect={(e) => e.preventDefault()}
                  onCheckedChange={(c) =>
                    onChange(
                      c
                        ? [...selected.filter((v) => v !== o.value), o.value]
                        : selected.filter((v) => v !== o.value),
                    )
                  }
                >
                  <Mark on={on} />
                  {o.label}
                </Menu.CheckboxItem>
              );
            })
          ) : (
            <Menu.RadioGroup
              value={selected[0] ?? ''}
              onValueChange={(v) => onChange(v === '' ? [] : [v])}
            >
              {options.map((o) => (
                <Menu.RadioItem key={o.value} value={o.value} className={item}>
                  <Mark on={selected[0] === o.value} />
                  {o.label}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          )}
          {selected.length > 0 && (
            <>
              <Menu.Separator className="my-1 h-px bg-border" />
              <Menu.Item className={item} onSelect={() => onChange([])}>
                <Mark on={false} />
                Clear
              </Menu.Item>
            </>
          )}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
