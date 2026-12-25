import { useEffect } from 'react';
import { useBlocker } from 'react-router';
import { ConfirmDialog } from '../components/ui/confirm.tsx';

export const LEAVE_TEXT = 'You have unsent changes. Leave anyway?';

/**
 * DC-07: while `dirty` (changes not yet confirmed by the server), navigating to another page inside
 * the app asks first, and closing or reloading the tab triggers the browser's `beforeunload` prompt.
 * Nothing happens while everything is synced. Render the returned element.
 */
export function useLeaveGuard(dirty: boolean) {
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      dirty && currentLocation.pathname !== nextLocation.pathname,
  );
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      // older browsers show the prompt only with a returnValue
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);
  // everything got synced while the question was open: go on
  useEffect(() => {
    if (blocker.state === 'blocked' && !dirty) blocker.proceed();
  }, [blocker, dirty]);
  return (
    <ConfirmDialog
      open={blocker.state === 'blocked'}
      title={LEAVE_TEXT}
      description="Your latest edits have not reached the server yet. If you leave now they may be lost."
      confirmLabel="Leave"
      destructive
      onConfirm={() => blocker.proceed?.()}
      onCancel={() => blocker.reset?.()}
    />
  );
}
