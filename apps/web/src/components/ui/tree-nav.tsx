import { ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

export interface TreeNavItem {
  id: string;
  parent_id?: string | null;
  parentId?: string | null;
  label: string;
  icon?: ReactNode;
  badge?: ReactNode;
}

export interface TreeNavProps {
  items: TreeNavItem[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  defaultExpandedIds?: string[];
  label?: string;
  className?: string;
}

function getParentId(item: TreeNavItem): string | null {
  return item.parent_id ?? item.parentId ?? null;
}

export function TreeNav({
  items,
  selectedId,
  onSelect,
  defaultExpandedIds,
  label = 'Navigation tree',
  className,
}: TreeNavProps) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(defaultExpandedIds ?? []));

  const childrenByParent = useMemo(() => {
    const map = new Map<string | null, TreeNavItem[]>();
    const ids = new Set(items.map((i) => i.id));
    for (const item of items) {
      const rawParent = getParentId(item);
      const parentKey = rawParent && ids.has(rawParent) ? rawParent : null;
      const list = map.get(parentKey) ?? [];
      list.push(item);
      map.set(parentKey, list);
    }
    return map;
  }, [items]);

  const toggle = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleKeyDown = (
    e: KeyboardEvent<HTMLElement>,
    item: TreeNavItem,
    hasChildren: boolean,
  ) => {
    const isExpanded = expanded.has(item.id);
    if (e.key === 'ArrowRight' && hasChildren && !isExpanded) {
      e.preventDefault();
      toggle(item.id);
    } else if (e.key === 'ArrowLeft' && hasChildren && isExpanded) {
      e.preventDefault();
      toggle(item.id);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect?.(item.id);
    }
  };

  const renderBranch = (parentId: string | null, depth: number) => {
    const nodes = childrenByParent.get(parentId) ?? [];
    if (nodes.length === 0) return null;
    return nodes.map((item) => {
      const children = childrenByParent.get(item.id) ?? [];
      const hasChildren = children.length > 0;
      const isExpanded = expanded.has(item.id);
      const isSelected = selectedId === item.id;
      return (
        <li
          key={item.id}
          role="treeitem"
          aria-expanded={hasChildren ? isExpanded : undefined}
          aria-selected={isSelected}
          className="list-none"
        >
          <div
            className={cn(
              'flex items-center gap-1 rounded-lg py-1.5 pr-2 text-sm transition-colors',
              isSelected
                ? 'bg-primary-soft font-medium text-on-primary-soft'
                : 'text-ink hover:bg-plum-soft',
            )}
            style={{ paddingLeft: `${depth * 16 + 8}px` }}
          >
            {hasChildren ? (
              <button
                type="button"
                aria-label={isExpanded ? `Collapse ${item.label}` : `Expand ${item.label}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggle(item.id);
                }}
                className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring"
              >
                {isExpanded ? (
                  <ChevronDown className="size-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3.5" aria-hidden="true" />
                )}
              </button>
            ) : (
              <span className="inline-block size-5 shrink-0" aria-hidden="true" />
            )}
            <button
              type="button"
              onClick={() => onSelect?.(item.id)}
              onKeyDown={(e) => handleKeyDown(e, item, hasChildren)}
              className="flex min-w-0 flex-1 items-center gap-2 truncate text-left focus-visible:outline-2 focus-visible:outline-focus-ring"
            >
              {item.icon && <span className="shrink-0 text-muted">{item.icon}</span>}
              <span className="truncate">{item.label}</span>
            </button>
            {item.badge && <span className="shrink-0 text-xs text-muted">{item.badge}</span>}
          </div>
          {hasChildren && isExpanded && (
            <ul role="group" className="m-0 p-0">
              {renderBranch(item.id, depth + 1)}
            </ul>
          )}
        </li>
      );
    });
  };

  return (
    <ul role="tree" aria-label={label} className={cn('m-0 flex flex-col gap-0.5 p-0', className)}>
      {renderBranch(null, 0)}
    </ul>
  );
}
