import { cn } from '../../lib/utils.ts';

export type StatusCategory = 'open' | 'in_progress' | 'done' | 'skipped';

const CATEGORY_STYLES: Record<StatusCategory, { pill: string; dot: string; defaultLabel: string }> =
  {
    open: {
      pill: 'bg-status-open-bg text-status-open',
      dot: 'bg-status-open',
      defaultLabel: 'Open',
    },
    in_progress: {
      pill: 'bg-status-in-progress-bg text-status-in-progress',
      dot: 'bg-status-in-progress',
      defaultLabel: 'In progress',
    },
    done: {
      pill: 'bg-status-done-bg text-status-done',
      dot: 'bg-status-done',
      defaultLabel: 'Done',
    },
    skipped: {
      pill: 'bg-status-skipped-bg text-status-skipped',
      dot: 'bg-status-skipped',
      defaultLabel: 'Skipped',
    },
  };

export interface StatusPillProps {
  category: StatusCategory;
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function StatusPill({ category, label, size = 'sm', className }: StatusPillProps) {
  const style = CATEGORY_STYLES[category] ?? CATEGORY_STYLES.open;
  return (
    <span
      data-status-category={category}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full font-medium whitespace-nowrap',
        size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-7 px-3 text-[13px]',
        style.pill,
        className,
      )}
    >
      <span className={cn('size-1.5 shrink-0 rounded-full', style.dot)} aria-hidden="true" />
      <span>{label ?? style.defaultLabel}</span>
    </span>
  );
}
