import { X } from 'lucide-react';
import { dismissToast, openToastPath, useToasts, type Toast } from '../lib/toast.ts';
import { cn } from '../lib/utils.ts';
import { Button } from './ui/button.tsx';

/** The toast stack (bottom centre): a polite status region, errors in an alert region. */
export function Toaster() {
  const toasts = useToasts();
  const errors = toasts.filter((t) => t.tone === 'error');
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4">
      <div role="status" aria-live="polite" className="contents">
        {toasts
          .filter((t) => t.tone !== 'error')
          .map((t) => (
            <ToastView key={t.id} toast={t} />
          ))}
      </div>
      {/* an alert is announced when it appears: the region exists only while it holds errors */}
      {errors.length > 0 && (
        <div role="alert" className="contents">
          {errors.map((t) => (
            <ToastView key={t.id} toast={t} />
          ))}
        </div>
      )}
    </div>
  );
}

function ToastView({ toast: t }: { toast: Toast }) {
  return (
    <div
      data-tone={t.tone}
      className={cn(
        'pointer-events-auto flex max-w-md items-center gap-3 rounded-md border px-4 py-2 text-sm shadow-lg',
        t.tone === 'error'
          ? 'border-danger bg-danger-bg text-danger'
          : 'border-border bg-ink text-surface',
      )}
    >
      <span>{t.message}</span>
      {t.action && (
        <Button
          variant="link"
          size="inline"
          type="button"
          className="font-semibold text-current underline underline-offset-2"
          onClick={() => {
            dismissToast(t.id);
            t.action?.onClick();
          }}
        >
          {t.action.label}
        </Button>
      )}
      {t.open && (
        <Button
          variant="link"
          size="inline"
          type="button"
          className="font-semibold text-current underline underline-offset-2"
          onClick={() => {
            dismissToast(t.id);
            if (t.open) openToastPath(t.open);
          }}
        >
          Open
        </Button>
      )}
      <Button
        variant="ghost"
        size="icon"
        type="button"
        aria-label="Dismiss"
        className="size-6 text-current opacity-70 hover:bg-transparent hover:opacity-100"
        onClick={() => dismissToast(t.id)}
      >
        <X aria-hidden="true" className="size-4" />
      </Button>
    </div>
  );
}
