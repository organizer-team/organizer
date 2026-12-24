import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { takeReturnTo } from '../auth/return-to.ts';
import { useSession } from '../auth/session.tsx';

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
  useEffect(() => {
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
  }, [completeSignIn, navigate]);
  return (
    <main
      aria-busy="true"
      className="flex min-h-dvh items-center justify-center bg-surface text-muted"
    >
      <p>Signing in…</p>
    </main>
  );
}
