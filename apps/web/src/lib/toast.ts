import { useSyncExternalStore } from 'react';

/**
 * App-wide toasts (decision 6): a message, optionally one action ("Undo") and "Open" (a path in the
 * app: a toast that reports an item moved somewhere else opens it in its new place, PR 13); each
 * disappears after `duration` ms, else after the default lifetime (`setToastLifetime`: `TOAST_MS`, 5 s,
 * also the Undo window, in the app; null, no auto-dismiss, in unit tests).
 */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: number;
  message: string;
  action?: ToastAction;
  /** "Open": the app path of the item in its new place (followed with the router). */
  open?: string;
  tone: 'info' | 'error';
}

export const TOAST_MS = 5000;
export const UPDATE_FAILED = 'Couldn’t update. Try again';

/** How long a toast stays without its own `duration`; null: until dismissed (unit tests). */
let lifetime: number | null = TOAST_MS;

/**
 * Sets the default lifetime (null: no auto-dismiss). Unit tests turn it off, so a click on a toast's
 * Undo never races the 5 s timer on a loaded runner; the Toaster tests turn it back on.
 */
export function setToastLifetime(ms: number | null): void {
  lifetime = ms;
}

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
  opts: { action?: ToastAction; open?: string; tone?: Toast['tone']; duration?: number } = {},
): number {
  const id = nextId++;
  toasts = [
    ...toasts,
    { id, message, action: opts.action, open: opts.open, tone: opts.tone ?? 'info' },
  ].slice(-3);
  const ms = opts.duration ?? lifetime;
  if (ms !== null)
    timers.set(
      id,
      setTimeout(() => dismissToast(id), ms),
    );
  emit();
  return id;
}

type Navigate = (to: string) => void;
let navigator: Navigate | null = null;

/** The router's navigate, set by the signed-in shell (the toasts render outside the router). */
export function setToastNavigator(n: Navigate | null): void {
  navigator = n;
}

/** Follows a toast's "Open" (the router when the shell registered it, else a page load). */
export function openToastPath(to: string): void {
  if (navigator) navigator(to);
  else window.location.assign(to);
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

let toastPressedAt = -Infinity;

/**
 * How long after a press on a toast a detached "outside" target still counts as that press: Radix
 * handles a touch press at its click, which follows within a tap's duration (well under 1 s).
 */
const TOAST_PRESS_WINDOW_MS = 1000;

/** The Toaster records a press on a toast (its Undo, Open, ✕). */
export function markToastPress(): void {
  toastPressedAt = performance.now();
}

/**
 * True when the press that a modal sheet sees as "outside" began on a toast. Radix may handle a
 * touch press only at its click, after the toast (and its button) is already gone, so the target
 * alone cannot tell (2026-12-29).
 */
export function pressedOnToast(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest('[data-toaster]')) return true;
  return (
    target instanceof Node &&
    !target.isConnected &&
    performance.now() - toastPressedAt < TOAST_PRESS_WINDOW_MS
  );
}
