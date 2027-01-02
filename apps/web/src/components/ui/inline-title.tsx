import { AlertTriangle, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '../../lib/utils.ts';
import { Button } from './button.tsx';

export interface InlineTitleProps {
  value: string;
  onSave: (next: string) => void | Promise<void>;
  onRetry?: () => void;
  conflict?: boolean;
  conflictMessage?: string;
  placeholder?: string;
  disabled?: boolean;
  label?: string;
  as?: 'h1' | 'h2' | 'h3';
  className?: string;
}

function isConflictError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  if ('status' in err && (err as { status?: unknown }).status === 409) return true;
  if ('code' in err && (err as { code?: unknown }).code === 'CONFLICT') return true;
  return false;
}

export function InlineTitle({
  value,
  onSave,
  onRetry,
  conflict = false,
  conflictMessage = 'This title was updated elsewhere (409 conflict).',
  placeholder = 'Untitled',
  disabled = false,
  label = 'Title',
  as = 'h1',
  className,
}: InlineTitleProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  const [localConflict, setLocalConflict] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const skipBlurRef = useRef(false);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const showConflict = conflict || localConflict;

  const commit = async () => {
    const trimmed = draft.trim();
    setEditing(false);
    if (!trimmed || trimmed === value) {
      setDraft(value);
      return;
    }
    setLocalConflict(false);
    try {
      await onSave(trimmed);
    } catch (err) {
      if (isConflictError(err)) {
        setLocalConflict(true);
      } else {
        setDraft(value);
      }
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      skipBlurRef.current = true;
      void commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      skipBlurRef.current = true;
      setDraft(value);
      setEditing(false);
    }
  };

  const headingSize = as === 'h1' ? 'text-2xl' : as === 'h2' ? 'text-xl' : 'text-base';

  const HeadingTag = as;

  return (
    <div className={cn('flex flex-col gap-2', className)}>
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          value={draft}
          aria-label={label}
          placeholder={placeholder}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => {
            if (skipBlurRef.current) {
              skipBlurRef.current = false;
              return;
            }
            void commit();
          }}
          onKeyDown={handleKeyDown}
          className={cn(
            'w-full rounded-lg border border-primary bg-surface-raised px-2 py-1 font-heading font-semibold text-heading focus:outline-none',
            headingSize,
          )}
        />
      ) : (
        <HeadingTag className={cn('font-heading font-semibold text-heading', headingSize)}>
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (!disabled) {
                setDraft(value);
                setEditing(true);
              }
            }}
            className={cn(
              'w-full rounded-lg px-1 py-0.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
              !disabled && 'hover:bg-plum-soft/60',
              !value && 'text-muted',
            )}
          >
            {value || placeholder}
          </button>
        </HeadingTag>
      )}
      {showConflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger-bg px-3 py-2 text-xs text-danger"
        >
          <span className="inline-flex items-center gap-1.5 font-medium">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{conflictMessage}</span>
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => {
              setLocalConflict(false);
              if (onRetry) {
                onRetry();
              } else {
                setDraft(value);
              }
            }}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            <span>Retry</span>
          </Button>
        </div>
      )}
    </div>
  );
}
