import { useEffect, useRef, useState } from 'react';
import { useDocumentTitle } from '../lib/document-title.ts';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { takeReturnTo } from '../auth/return-to.ts';
import { useSession, type IdentityProvider } from '../auth/session.tsx';
import { takeSignOutNote } from '../auth/signout-note.ts';
import { Logo } from '../components/Logo.tsx';
import { cn } from '../lib/utils.ts';
import { Button } from '../components/ui/button.tsx';

export interface SignInScreenProps {
  onSignIn: (idp: IdentityProvider) => void;
  /** A sign-in is starting: the buttons are disabled (ON-01 c4). */
  pending?: IdentityProvider | null;
  /** Shown above the buttons (a sign-in that did not complete, offline). */
  message?: string | null;
  /** An information line above the buttons (a sign-out that could not revoke the session). */
  note?: string | null;
}

/** S-01: logo, wordmark, tagline, the two providers, Terms and Privacy. */
export function SignInScreen({
  onSignIn,
  pending = null,
  message = null,
  note = null,
}: SignInScreenProps) {
  const providers: { idp: IdentityProvider; label: string }[] = [
    { idp: 'google', label: 'Continue with Google' },
    { idp: 'github', label: 'Continue with GitHub' },
  ];
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-sidebar px-6 text-ink">
      <div className="flex w-full max-w-[420px] flex-col items-center gap-5 rounded-[20px] bg-surface-raised px-10 py-11 text-center shadow-[0_20px_50px_color-mix(in_srgb,var(--ink)_12%,transparent)]">
        <Logo size={56} />
        <h1 className="font-heading text-4xl font-semibold text-heading">organizer</h1>
        <p className="text-[15px] text-muted">
          Notes, tasks and events — for you and the people you share with.
        </p>
        {note && (
          <p role="status" className="w-full rounded-md bg-surface px-4 py-3 text-sm text-muted">
            {note}
          </p>
        )}
        {message && (
          <p role="alert" className="w-full rounded-md bg-danger-bg px-4 py-3 text-sm text-danger">
            {message}
          </p>
        )}
        <div className="flex w-full flex-col gap-3" aria-busy={pending !== null}>
          {providers.map(({ idp, label }) => (
            <Button
              key={idp}
              variant="secondary"
              className={cn(
                'h-12 w-full rounded-xl text-[15px] font-semibold',
                idp === 'github' &&
                  'border-transparent bg-ink text-surface hover:bg-ink hover:opacity-90',
              )}
              disabled={pending !== null}
              onClick={() => onSignIn(idp)}
            >
              {pending === idp ? 'Signing in…' : label}
            </Button>
          ))}
        </div>
        <p className="text-xs text-muted">
          By continuing you agree to the{' '}
          <Link className="text-primary underline hover:text-ink" to="/terms">
            Terms
          </Link>{' '}
          and{' '}
          <Link className="text-primary underline hover:text-ink" to="/privacy">
            Privacy policy
          </Link>
          .
        </p>
      </div>
    </main>
  );
}

/** `/signin`: starts PKCE with `kc_idp_hint`; a signed-in user goes on to the return target. */
export function SignInPage() {
  useDocumentTitle('Sign in');
  const session = useSession();
  const [params] = useSearchParams();
  const [pending, setPending] = useState<IdentityProvider | null>(null);
  const [message, setMessage] = useState<string | null>(
    params.get('error') ? 'Sign-in failed. Please try again.' : null,
  );
  // taken once per mount (StrictMode: the initializer may run twice, the second read finds nothing)
  const [note] = useState<string | null>(() => takeSignOutNote());
  const navigate = useNavigate();
  const again = params.get('again') !== null;
  const leaving = !session.isLoading && session.signedIn && !again;
  // taking the target clears it: only once, StrictMode runs the effect twice
  const taken = useRef(false);
  useEffect(() => {
    if (!leaving || taken.current) return;
    taken.current = true;
    void navigate(takeReturnTo(), { replace: true });
  }, [leaving, navigate]);
  // also until the stored user is read: a signed-in user must not see the buttons flash (browser Back)
  if (leaving || (session.isLoading && !again))
    return <main aria-busy="true" className="min-h-dvh bg-surface" />;
  const onSignIn = (idp: IdentityProvider) => {
    if (navigator.onLine === false) {
      setMessage("You're offline. Check your connection and try again.");
      return;
    }
    setMessage(null);
    setPending(idp);
    session.signIn(idp).catch(() => {
      setPending(null);
      setMessage('Sign-in failed. Please try again.');
    });
  };
  return <SignInScreen onSignIn={onSignIn} pending={pending} message={message} note={note} />;
}
