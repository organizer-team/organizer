import { Logo } from './Logo.tsx';
import { Button } from './ui/button.tsx';

/** Full page for a token without the client role `user` (API 403 `no_access`). */
export function NoAccessScreen({ onSignOut }: { onSignOut: () => void }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <Logo size={48} />
      <h1 className="font-heading text-3xl font-semibold text-heading">No access</h1>
      <p className="max-w-md text-muted">
        Your account is signed in but does not have access to Organizer. Sign out and use another
        account, or ask the administrator for access.
      </p>
      <Button size="lg" onClick={onSignOut}>
        Sign out
      </Button>
    </main>
  );
}
