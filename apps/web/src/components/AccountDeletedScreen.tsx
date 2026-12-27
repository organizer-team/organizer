import { ApiError } from '@organizer/shared';
import { useSession } from '../auth/session.tsx';
import { Button } from './ui/button.tsx';
import { SignOutButton } from './SignOutButton.tsx';

/** The API answered 403 `account_deleted`: this sign-in belongs to a deleted Organizer account. */
export const isAccountDeleted = (err: unknown) =>
  err instanceof ApiError && err.status === 403 && err.code === 'account_deleted';

/** ON-02 c6, ADR-025: a deleted account never comes back; delete the sign-in account or sign out. */
export function AccountDeletedScreen() {
  const session = useSession();
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-surface px-6 text-center text-ink">
      <h1 className="font-heading text-3xl font-semibold text-heading">
        Your Organizer account was deleted.
      </h1>
      <p className="max-w-md text-muted">
        Its data is gone and it can’t be restored. Your sign-in account still exists; you can delete
        it too.
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="lg" onClick={() => void session.deleteAccount()}>
          Delete sign-in account
        </Button>
        <SignOutButton size="lg" variant="outline" onSignOut={() => session.signOut()} />
      </div>
    </main>
  );
}
