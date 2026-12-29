import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.ts';

/** The label column of every field row in a sheet or panel (112 px). */
export const FIELD_LABEL_WIDTH = 112;

/**
 * A field row of a sheet or panel: the label in a fixed 112 px column on the left, the control on
 * the right; every row is at least 40 px high (the control height), 12 px between the columns. All
 * controls of a column start at the same left edge and fill its width (chips such as "+ Link" start
 * at that edge). Below 600 px the label sits above the field (2026-12-29).
 */
export function FieldRow({
  label,
  htmlFor,
  children,
  className,
}: {
  label: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  className?: string;
}) {
  const labelClass = 'text-xs font-medium text-muted';
  return (
    <div
      data-field-row=""
      className={cn(
        'grid min-h-10 grid-cols-[112px_minmax(0,1fr)] items-center gap-x-3',
        // below 600 px the label goes above its field (one column), so the field gets the width
        'max-[600px]:min-h-0 max-[600px]:grid-cols-1 max-[600px]:gap-y-1',
        className,
      )}
    >
      {htmlFor ? (
        <label htmlFor={htmlFor} className={labelClass}>
          {label}
        </label>
      ) : (
        <span className={labelClass}>{label}</span>
      )}
      <div data-field-column="" className="min-w-0">
        {children}
      </div>
    </div>
  );
}
