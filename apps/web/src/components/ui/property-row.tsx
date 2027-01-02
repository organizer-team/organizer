import { Plus } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

export interface PropertyRowProps {
  label: string;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function PropertyRow({ label, icon, children, className }: PropertyRowProps) {
  return (
    <div
      className={cn(
        'grid grid-cols-[minmax(110px,140px)_1fr] items-center gap-3 py-1.5 text-sm',
        className,
      )}
    >
      <div className="flex items-center gap-2 truncate text-muted">
        {icon && <span className="shrink-0">{icon}</span>}
        <span className="truncate">{label}</span>
      </div>
      <div className="min-w-0 text-ink">{children}</div>
    </div>
  );
}

export interface AddPropertyButtonProps {
  onClick?: () => void;
  label?: string;
  disabled?: boolean;
  className?: string;
}

export function AddPropertyButton({
  onClick,
  label = 'Add property',
  disabled = false,
  className,
}: AddPropertyButtonProps) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={disabled}
      onClick={onClick}
      className={cn('text-muted hover:text-ink', className)}
    >
      <Plus className="size-3.5" aria-hidden="true" />
      <span>{label}</span>
    </Button>
  );
}
