import type { InviteInfo } from '@organizer/shared';
import { useDocumentTitle } from '../lib/document-title.ts';
import { ApiError } from '@organizer/shared';
import type { ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useAcceptInvite, useInviteInfo } from '../api/people.ts';
import { saveReturnTo } from '../auth/return-to.ts';
import { Avatar } from '../components/Avatar.tsx';
import { Logo } from '../components/Logo.tsx';
import { roleLabel } from '../components/SpaceSwitcher.tsx';
import { Button } from '../components/ui/button.tsx';
import { showToast } from '../lib/toast.ts';

// `/invite/:token` (IV-*): signed out a sign-in prompt (the link is the return target); signed in
// the space and inviter from `GET /api/invites/:token`, then "Join <space>" or "Not now" (to `/`, the
// invite stays pending; the API has no decline route). Every ordered error
// code of inspect/accept has its own message.

/** The message of an invite error (inspect or accept), with a link where one helps. */
export function inviteErrorText(err: unknown): { title: string; text: string; spaceId?: string } {
  const code = err instanceof ApiError ? err.code : null;
  const body = err instanceof ApiError ? (err.body as Record<string, unknown> | null) : null;
  switch (code) {
    case 'invite_not_found':
      return {
        title: 'Invite not found',
        text: 'This link is not valid. Check that you copied all of it, or ask for a new invite.',
      };
    case 'invite_expired':
      return {
        title: 'This invite has expired',
        text: 'Invites work for 7 days. Ask the person who invited you for a new one.',
      };
    case 'invite_revoked':
      return {
        title: 'This invite was revoked',
        text: 'The owner withdrew it. Ask them for a new invite if you still need access.',
      };
    case 'invite_used':
      return {
        title: 'This invite was already used',
        text: 'Each invite link works once. Ask for a new invite.',
      };
    case 'space_deleted':
      return {
        title: 'This space was deleted',
        text: 'The space is in the trash, so it can’t be joined.',
      };
    case 'invite_email_mismatch': {
      const masked = typeof body?.maskedEmail === 'string' ? body.maskedEmail : null;
      return {
        title: 'This invite is for another email',
        text: `${masked ? `It was sent to ${masked}. ` : ''}Sign in with that account to accept it.`,
      };
    }
    case 'email_not_verified':
      return {
        title: 'Verify your email first',
        text: 'Your sign-in email is not verified. Verify it with your sign-in provider, then open the link again.',
      };
    case 'already_member': {
      const name = typeof body?.spaceName === 'string' ? body.spaceName : 'this space';
      return {
        title: 'You are already a member',
        text: `You already have access to ${name}.`,
        spaceId: typeof body?.spaceId === 'string' ? body.spaceId : undefined,
      };
    }
    case 'personal_space':
      return { title: 'This space can’t be shared', text: 'A personal space has only its owner.' };
    default:
      return { title: 'Couldn’t open the invite', text: 'Check your connection and try again.' };
  }
}

const inviteCodes = new Set([
  'invite_not_found',
  'invite_expired',
  'invite_revoked',
  'invite_used',
  'space_deleted',
  'invite_email_mismatch',
  'email_not_verified',
  'already_member',
  'personal_space',
]);

function Frame({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-surface px-6 text-ink">
      <div className="flex w-full max-w-sm flex-col items-center gap-5 text-center">
        <Logo size={48} />
        {children}
      </div>
    </main>
  );
}

/** Signed out: the link is kept as the return target, then the sign-in screen. */
export function InviteSignInPrompt() {
  const navigate = useNavigate();
  return (
    <Frame>
      <h1 className="font-heading text-2xl font-semibold text-heading">You’ve been invited</h1>
      <p className="text-muted">Sign in to see the invite and join the space.</p>
      <Button
        onClick={() => {
          saveReturnTo(`${window.location.pathname}${window.location.search}`);
          void navigate('/signin');
        }}
      >
        Sign in
      </Button>
    </Frame>
  );
}

export function InviteDetails({
  info,
  pending,
  error,
  onJoin,
  onNotNow,
}: {
  info: InviteInfo;
  pending: boolean;
  error: unknown;
  onJoin: () => void;
  /** "Not now": to the user's spaces; nothing is sent, the invite stays pending (SP-11 c4). */
  onNotNow?: () => void;
}) {
  const e = error ? inviteErrorText(error) : null;
  return (
    <Frame>
      <h1 className="font-heading text-2xl font-semibold text-heading">Join {info.spaceName}</h1>
      <div className="flex items-center gap-2 text-sm text-muted">
        {info.inviterName && <Avatar name={info.inviterName} url={info.inviterAvatarUrl} />}
        <span>
          {info.inviterName ?? 'Someone'} invited you as {roleLabel[info.role].toLowerCase()}.
        </span>
      </div>
      {e && (
        <p role="alert" className="w-full rounded-md bg-danger-bg px-4 py-3 text-sm text-danger">
          {e.title}. {e.text}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button disabled={pending} onClick={onJoin}>
          Join {info.spaceName}
        </Button>
        {onNotNow ? (
          <Button variant="secondary" disabled={pending} onClick={onNotNow}>
            Not now
          </Button>
        ) : (
          <Button variant="secondary" asChild>
            <Link to="/">Not now</Link>
          </Button>
        )}
      </div>
    </Frame>
  );
}

export function InviteError({ error }: { error: unknown }) {
  const e = inviteErrorText(error);
  return (
    <Frame>
      <h1 className="font-heading text-2xl font-semibold text-heading">{e.title}</h1>
      <p className="text-muted">{e.text}</p>
      {e.spaceId ? (
        <Link className="text-primary underline" to={`/s/${e.spaceId}/inbox`}>
          Open the space
        </Link>
      ) : (
        <Link className="text-primary underline" to="/">
          Go to my spaces
        </Link>
      )}
    </Frame>
  );
}

export function InvitePage() {
  useDocumentTitle('Invite');
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const info = useInviteInfo(token, true);
  const accept = useAcceptInvite();
  if (info.isPending)
    return (
      <Frame>
        <p aria-busy="true" className="text-muted">
          Loading the invite…
        </p>
      </Frame>
    );
  if (info.isError) return <InviteError error={info.error} />;
  // a refusal at accept (the invite changed meanwhile) replaces the screen; a network error stays inline
  if (accept.error instanceof ApiError && inviteCodes.has(accept.error.code ?? ''))
    return <InviteError error={accept.error} />;
  return (
    <InviteDetails
      info={info.data}
      pending={accept.isPending}
      error={accept.error}
      onNotNow={() => void navigate('/')}
      onJoin={() =>
        accept.mutate(token, {
          onSuccess: (s) => {
            showToast(`You joined ${s.name} as ${roleLabel[info.data.role].toLowerCase()}`);
            void navigate(`/s/${s.id}/inbox`, { replace: true });
          },
        })
      }
    />
  );
}
