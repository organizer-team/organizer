import { CloudOff, RefreshCw } from 'lucide-react';
import type { Connection } from '../lib/status.ts';

const text: Record<Exclude<Connection, 'online'>, string> = {
  offline: "You're offline. Reconnecting…",
  unavailable: "Can't reach the server, retrying…",
};

/** Non-blocking connection state (CE-01, CE-03); nothing while online. */
export function ConnectionBanner({ connection }: { connection: Connection }) {
  if (connection === 'online') return null;
  const Icon = connection === 'offline' ? CloudOff : RefreshCw;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 border-b border-border-strong bg-surface-raised px-4 py-2 text-sm text-ink"
    >
      <Icon aria-hidden="true" className="size-4 text-muted" />
      <span>{text[connection]}</span>
    </div>
  );
}
