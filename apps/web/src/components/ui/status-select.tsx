import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils.ts';
import { StatusPill, type StatusCategory } from './status-pill.tsx';

export interface StatusOption {
  id: string;
  name: string;
  category: StatusCategory;
}

export interface StatusSelectProps {
  options: StatusOption[];
  value: string;
  onChange: (id: string) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
}

export function StatusSelect({
  options,
  value,
  onChange,
  disabled = false,
  label = 'Task status',
  className,
}: StatusSelectProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.id === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className={cn('relative inline-block', className)}>
      <button
        type="button"
        disabled={disabled}
        aria-label={selected ? `${label}: ${selected.name}` : `${label}: Select status`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex items-center gap-1.5 rounded-full border border-transparent py-0.5 pr-1.5 pl-0.5 transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring disabled:opacity-50"
      >
        {selected ? (
          <StatusPill category={selected.category} label={selected.name} size="sm" />
        ) : (
          <span className="px-2 text-xs text-muted">Select status</span>
        )}
        <ChevronDown className="size-3.5 text-muted" aria-hidden="true" />
      </button>

      {open && (
        <ul
          role="listbox"
          aria-label={label}
          className="absolute left-0 top-full z-[60] mt-1.5 min-w-[180px] rounded-xl border border-border-card bg-surface-raised p-1.5 shadow-lg"
        >
          {options.map((opt) => {
            const isSelected = opt.id === value;
            return (
              <li key={opt.id} role="option" aria-selected={isSelected} className="list-none">
                <button
                  type="button"
                  onClick={() => {
                    onChange(opt.id);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition-colors',
                    isSelected ? 'bg-primary-soft/60' : 'hover:bg-plum-soft',
                  )}
                >
                  <StatusPill category={opt.category} label={opt.name} size="sm" />
                  {isSelected && <Check className="size-3.5 text-primary" aria-hidden="true" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
