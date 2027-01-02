import { AlertCircle, CheckCircle2, CloudOff, RefreshCw } from 'lucide-react';
import { cn } from '../../lib/utils.ts';
import { AvatarStack, type AvatarStackPerson } from './avatar-stack.tsx';

export interface PresenceAvatarsProps {
  collaborators: AvatarStackPerson[];
  max?: number;
  className?: string;
}

export function PresenceAvatars({ collaborators, max = 4, className }: PresenceAvatarsProps) {
  if (collaborators.length === 0) return null;
  return (
    <div
      className={cn('inline-flex items-center gap-2', className)}
      aria-label={`${collaborators.length} active collaborator${collaborators.length === 1 ? '' : 's'}`}
    >
      <span className="size-2 rounded-full bg-success" aria-hidden="true" />
      <AvatarStack people={collaborators} max={max} size="sm" label="Active collaborators" />
    </div>
  );
}

export type SyncState = 'synced' | 'syncing' | 'offline' | 'error';

const SYNC_CONFIG: Record<SyncState, { label: string; classes: string }> = {
  synced: {
    label: 'Synced',
    classes: 'bg-surface-raised text-success border-border',
  },
  syncing: {
    label: 'Syncing…',
    classes: 'bg-surface-raised text-muted border-border',
  },
  offline: {
    label: 'Offline',
    classes: 'bg-attention text-attention-ink border-transparent',
  },
  error: {
    label: 'Sync error',
    classes: 'bg-danger-bg text-danger border-transparent',
  },
};

export interface SyncBadgeProps {
  state: SyncState;
  label?: string;
  className?: string;
}

export function SyncBadge({ state, label, className }: SyncBadgeProps) {
  const cfg = SYNC_CONFIG[state];
  return (
    <span
      role="status"
      data-sync-state={state}
      className={cn(
        'inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium',
        cfg.classes,
        className,
      )}
    >
      {state === 'synced' && <CheckCircle2 className="size-3.5" aria-hidden="true" />}
      {state === 'syncing' && <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />}
      {state === 'offline' && <CloudOff className="size-3.5" aria-hidden="true" />}
      {state === 'error' && <AlertCircle className="size-3.5" aria-hidden="true" />}
      <span>{label ?? cfg.label}</span>
    </span>
  );
}
