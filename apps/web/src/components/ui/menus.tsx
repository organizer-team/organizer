import * as Menu from '@radix-ui/react-dropdown-menu';
import { Check, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { useNarrow } from '../../lib/breakpoint.ts';
import { cn } from '../../lib/utils.ts';
import { BottomSheet } from './bottom-sheet.tsx';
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

// ---------------------------------------------------------------------------------------------
// The ⋯ action menu (2026-12-29): a Radix dropdown on wide screens (collision handling: it flips
// and shifts so neither the menu nor a submenu is cut), a bottom sheet below the narrow-list
// breakpoint (`useNarrow`), where a submenu replaces the sheet's content, with a back arrow and its title in the header; the sheet
// keeps at least its height while drilling (2026-12-30).

/** Distance kept from the viewport edges by flyouts. */
export const MENU_COLLISION_PADDING = 8;

interface SheetMenu {
  close: () => void;
  drill: (label: string, content: ReactNode) => void;
}

/** Set inside a sheet menu: the entries render as sheet rows instead of Radix items. */
const SheetMenuContext = createContext<SheetMenu | null>(null);

const flyoutItem =
  'flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm outline-none data-[highlighted]:bg-surface';
const sheetItem =
  'flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-[15px] text-ink hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus-ring';

/**
 * A ⋯ menu: `trigger` is the button (a single element), `label` names the menu (the sheet's title).
 * Entries are `ActionMenuItem`, `ActionMenuSub` and `ActionMenuLabel`.
 */
export function ActionMenu({
  trigger,
  label,
  align = 'end',
  className,
  children,
}: {
  trigger: ReactElement;
  label: string;
  align?: 'start' | 'end';
  /** The flyout's extra classes (its minimum width). */
  className?: string;
  children: ReactNode;
}) {
  const narrow = useNarrow();
  if (narrow)
    return (
      <SheetActionMenu trigger={trigger} label={label}>
        {children}
      </SheetActionMenu>
    );
  return (
    <Menu.Root>
      <Menu.Trigger asChild>{trigger}</Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          align={align}
          collisionPadding={MENU_COLLISION_PADDING}
          className={cn(
            'z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] min-w-36 overflow-y-auto rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg',
            className,
          )}
        >
          {children}
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}

function SheetActionMenu({
  trigger,
  label,
  children,
}: {
  trigger: ReactElement;
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [sub, setSub] = useState<{ label: string; content: ReactNode } | null>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** The label of the submenu shown last (null: the top level). */
  const wasSub = useRef<string | null>(null);
  // drilling in focuses Back; going back focuses the submenu row that was used
  useEffect(() => {
    if (sub) backRef.current?.focus();
    else if (wasSub.current !== null) {
      // back: the submenu row that was used gets the focus again
      const used = wasSub.current;
      const rows = bodyRef.current?.querySelectorAll<HTMLElement>('[data-sub]') ?? [];
      Array.from(rows)
        .find((el) => el.dataset.sub === used)
        ?.focus();
    }
    wasSub.current = sub ? sub.label : null;
  }, [sub]);
  const sheetRef = useRef<HTMLDivElement>(null);
  /** The sheet's height when the drill-down began: it never shrinks below it while drilling. */
  const [floor, setFloor] = useState<number | undefined>(undefined);
  const ctx: SheetMenu = {
    close: () => {
      setOpen(false);
      setSub(null);
      setFloor(undefined);
    },
    drill: (l, content) => {
      const h = sheetRef.current?.getBoundingClientRect().height;
      setFloor((f) => Math.max(f ?? 0, h ? Math.ceil(h) : 0) || undefined);
      setSub({ label: l, content });
    },
  };
  return (
    <BottomSheet
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setSub(null);
          setFloor(undefined);
        }
      }}
      trigger={trigger}
      title={label}
      hideTitle={sub !== null}
      contentRef={sheetRef}
      minHeight={floor}
      data-menu-sheet=""
      // a submenu: a back arrow and its title in the header (the content below is replaced)
      header={
        sub && (
          <div data-menu-sheet-header="" className="flex items-center gap-1 px-2 pb-1">
            <button
              ref={backRef}
              type="button"
              aria-label="Back"
              className="flex size-11 shrink-0 items-center justify-center rounded-lg text-primary hover:bg-surface focus-visible:outline-2 focus-visible:outline-focus-ring"
              onClick={() => setSub(null)}
            >
              <ChevronLeft aria-hidden="true" className="size-5" />
            </button>
            <p aria-hidden="true" className="truncate text-[15px] font-semibold text-ink">
              {sub.label}
            </p>
          </div>
        )
      }
    >
      <SheetMenuContext.Provider value={ctx}>
        <div ref={bodyRef} className="flex flex-col px-2 pb-2">
          {sub ? (
            <div role="group" aria-label={sub.label} className="flex flex-col">
              {sub.content}
            </div>
          ) : (
            children
          )}
        </div>
      </SheetMenuContext.Provider>
    </BottomSheet>
  );
}

/** One entry of an `ActionMenu` (also inside a Radix menu content: then a Radix item). */
export function ActionMenuItem({
  onSelect,
  danger = false,
  className,
  children,
}: {
  onSelect: () => void;
  danger?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const sheet = useContext(SheetMenuContext);
  if (sheet)
    return (
      <button
        type="button"
        className={cn(sheetItem, danger && 'text-danger', className)}
        onClick={() => {
          sheet.close();
          onSelect();
        }}
      >
        {children}
      </button>
    );
  return (
    <Menu.Item className={cn(flyoutItem, danger && 'text-danger', className)} onSelect={onSelect}>
      {children}
    </Menu.Item>
  );
}

/** A submenu: a flyout on wide screens, a drill-down (with "Back") in the sheet. */
export function ActionMenuSub({
  label,
  className,
  children,
}: {
  label: string;
  /** The flyout's extra classes. */
  className?: string;
  children: ReactNode;
}) {
  const sheet = useContext(SheetMenuContext);
  if (sheet)
    return (
      <button
        type="button"
        data-sub={label}
        className={sheetItem}
        onClick={() => sheet.drill(label, children)}
      >
        <span className="flex-1">{label}</span>
        <ChevronRight aria-hidden="true" className="size-4 text-muted" />
      </button>
    );
  return (
    <Menu.Sub>
      <Menu.SubTrigger className={flyoutItem}>
        <span className="flex-1">{label}</span>
        <ChevronRight aria-hidden="true" className="size-4 text-muted" />
      </Menu.SubTrigger>
      <Menu.Portal>
        <Menu.SubContent
          aria-label={label}
          collisionPadding={MENU_COLLISION_PADDING}
          avoidCollisions
          className={cn(
            'z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] max-w-[calc(100vw-16px)] min-w-56 overflow-y-auto rounded-md border border-border bg-surface-raised p-1 text-ink shadow-lg',
            className,
          )}
        >
          {children}
        </Menu.SubContent>
      </Menu.Portal>
    </Menu.Sub>
  );
}

/** A note inside a menu ("It will move back to the Inbox"). */
export function ActionMenuLabel({ children }: { children: ReactNode }) {
  const sheet = useContext(SheetMenuContext);
  if (sheet) return <p className="px-3 py-1 text-xs text-muted">{children}</p>;
  return <Menu.Label className="px-2 py-1 text-xs text-muted">{children}</Menu.Label>;
}
