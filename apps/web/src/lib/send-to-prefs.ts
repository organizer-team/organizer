import { useCallback, useSyncExternalStore } from 'react';

const KEY = 'organizer.sendTo.skipInboxConfirm';

const listeners = new Set<() => void>();
function emit() {
  for (const l of listeners) l();
}

export function isInboxConfirmSuppressed(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function setInboxConfirmSuppressed(suppressed: boolean): void {
  try {
    if (suppressed) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // Storage unavailable.
  }
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Reactive per-device preference for skipping the "Move back to Inbox" confirmation dialog. */
export function useInboxConfirmSuppressed(): [boolean, (v: boolean) => void] {
  const value = useSyncExternalStore(subscribe, isInboxConfirmSuppressed, () => false);
  const set = useCallback((v: boolean) => setInboxConfirmSuppressed(v), []);
  return [value, set];
}
