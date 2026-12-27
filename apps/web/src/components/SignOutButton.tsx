import { useState, type ReactNode } from 'react';
import { Button, type ButtonProps } from './ui/button.tsx';

/**
 * A sign-out button that shows a pending state ("Signing out…", disabled) while the sign-out runs
 * (the revoke may take up to its timeout before the end-session redirect).
 */
export function SignOutButton({
  onSignOut,
  children = 'Sign out',
  ...props
}: Omit<ButtonProps, 'onClick' | 'children'> & {
  onSignOut: () => Promise<unknown> | unknown;
  children?: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  return (
    <Button
      {...props}
      disabled={pending || props.disabled}
      aria-busy={pending || undefined}
      onClick={() => {
        if (pending) return;
        setPending(true);
        // the page normally leaves (redirect): pending stays; after an error the button works again
        void Promise.resolve()
          .then(onSignOut)
          .catch(() => setPending(false));
      }}
    >
      {pending ? 'Signing out…' : children}
    </Button>
  );
}
