import { useSyncExternalStore } from 'react';

/**
 * App-wide toasts (decision 6): a message, optionally one action ("Undo"); each disappears after
 * `duration` ms (5 s by default, also the Undo window).
 */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: number;
  message: string;
  action?: ToastAction;
  tone: 'info' | 'error';
}

export const TOAST_MS = 5000;
export const UPDATE_FAILED = 'Couldn’t update. Try again';

let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit() {
  for (const l of listeners) l();
}

export function dismissToast(id: number): void {
  const t = timers.get(id);
  if (t !== undefined) clearTimeout(t);
  timers.delete(id);
  const next = toasts.filter((x) => x.id !== id);
  if (next.length === toasts.length) return;
  toasts = next;
  emit();
}

export function showToast(
  message: string,
  opts: { action?: ToastAction; tone?: Toast['tone']; duration?: number } = {},
): number {
  const id = nextId++;
  toasts = [...toasts, { id, message, action: opts.action, tone: opts.tone ?? 'info' }].slice(-3);
  timers.set(
    id,
    setTimeout(() => dismissToast(id), opts.duration ?? TOAST_MS),
  );
  emit();
  return id;
}

/** The error toast of a failed quick action (rolled back). */
export function showUpdateFailed(): number {
  return showToast(UPDATE_FAILED, { tone: 'error' });
}

export function clearToasts(): void {
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
  toasts = [];
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const get = () => toasts;

export function useToasts(): Toast[] {
  return useSyncExternalStore(subscribe, get, get);
}
