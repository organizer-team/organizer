import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { takeReturnTo } from '../auth/return-to.ts';
import { useSession } from '../auth/session.tsx';
import { Button } from '../components/ui/button.tsx';

/** `kc_action_status` of a return from a Keycloak action (ADR-025: `delete_account`), else null. */
export function kcActionStatus(href: string): string | null {
  try {
    return new URL(href).searchParams.get('kc_action_status');
  } catch {
    return null;
  }
}

/**
 * The return from `kc_action=delete_account` with `cancelled` or `error` (success shows Keycloak's
 * own page and never comes back): the Organizer account is already deleted, the sign-in account not.
 */
export function AccountNotDeletedScreen({
  status,
  onRetry,
  onDone,
}: {
  status: string;
  onRetry: () => void;
  onDone: () => void;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-surface px-6 text-ink">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="font-heading text-2xl font-semibold text-heading">
          Your sign-in account was not deleted
        </h1>
        <p className="text-muted">
          Your Organizer account and its data are deleted. The account you sign in with (Keycloak)
          still exists; you can delete it from your account settings there.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button onClick={onRetry}>
            {status === 'cancelled' ? 'Delete sign-in account' : 'Try again'}
          </Button>
          <Button variant="secondary" onClick={onDone}>
            Back to sign-in
          </Button>
        </div>
      </div>
    </main>
  );
}

/**
 * `/auth/callback`: finishes the code exchange and opens the return target (or `/`), replacing the
 * history entry. A late or duplicate callback never shows an error: if a user is signed in it goes on
 * as well; otherwise back to the sign-in screen with "Sign-in failed".
 */
export function CallbackPage() {
  const session = useSession();
  const navigate = useNavigate();
  const { completeSignIn } = session;
  // the effect re-runs when the session changes (the user just loaded): navigate only once, or the
  // second run would find the return target already taken
  const done = useRef(false);
  const [kcAction] = useState(() => kcActionStatus(window.location.href));
  useEffect(() => {
    if (kcAction !== null) return;
    let alive = true;
    void completeSignIn(window.location.href).then((ok) => {
      if (!alive || done.current) return;
      done.current = true;
      if (ok) void navigate(takeReturnTo(), { replace: true });
      else void navigate('/signin?error=1', { replace: true });
    });
    return () => {
      alive = false;
    };
  }, [completeSignIn, navigate, kcAction]);
  if (kcAction !== null)
    return (
      <AccountNotDeletedScreen
        status={kcAction}
        onRetry={() => void session.deleteAccount()}
        onDone={() => void navigate('/signin', { replace: true })}
      />
    );
  return (
    <main
      aria-busy="true"
      className="flex min-h-dvh items-center justify-center bg-surface text-muted"
    >
      <p>Signing in…</p>
    </main>
  );
}
