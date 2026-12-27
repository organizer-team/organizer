import { ApiError } from '@organizer/shared';
import { useState } from 'react';
import { useSession } from '../auth/session.tsx';
import { config } from '../config.ts';
import { Button } from './ui/button.tsx';
import { SignOutButton } from './SignOutButton.tsx';

/** The API answered 403 `missing_email`: the token has no email address (ON-02 c2). */
export const isMissingEmail = (err: unknown) =>
  err instanceof ApiError && err.status === 403 && err.code === 'missing_email';

/** The Keycloak account console of the realm we sign in with. */
export const accountConsoleUrl = `${config.oidcAuthority}/account`;

/** ON-02 c2: no email, no Organizer account; add a verified email or use another account. No Retry. */
export function MissingEmailScreen() {
  const session = useSession();
  const [failed, setFailed] = useState(false);
  const switchAccount = () => {
    setFailed(false);
    session.switchAccount().catch(() => setFailed(true));
  };
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <h1 className="font-heading text-3xl font-semibold text-heading">
        Your account has no email address.
      </h1>
      <p className="max-w-md text-muted">
        Organizer needs an email to sign you in. Add a verified email address to your sign-in
        account in the{' '}
        <a
          href={accountConsoleUrl}
          target="_blank"
          rel="noreferrer"
          className="text-primary underline underline-offset-4"
        >
          account console
        </a>{' '}
        (Personal info → Email, then verify it), or sign in with another account.
      </p>
      {failed && (
        <p role="alert" className="max-w-md rounded-md bg-danger-bg px-4 py-3 text-sm text-danger">
          Sign-in failed. Please try again.
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="lg" onClick={switchAccount}>
          Try another account
        </Button>
        <SignOutButton size="lg" variant="outline" onSignOut={() => session.signOut()} />
      </div>
    </main>
  );
}
