import type { Invite, InviteRole, Member, SpaceRole } from '@organizer/shared';
import { ApiError } from '@organizer/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Copy } from 'lucide-react';
import { useId, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { spacesKey, useMe, useSpaces } from '../api/hooks.ts';
import { itemsOf, useMembers } from '../api/para.ts';
import {
  peopleErrorText,
  useDeleteSpace,
  useFormerMembers,
  useInviteActions,
  useInvites,
  useMemberActions,
  useRenameSpace,
} from '../api/people.ts';
import { Avatar } from '../components/Avatar.tsx';
import { roleLabel } from '../components/SpaceSwitcher.tsx';
import { formatStamp } from '../components/task/TaskPanel.tsx';
import { LoadMore } from '../components/SortableList.tsx';
import { Button } from '../components/ui/button.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { showToast } from '../lib/toast.ts';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';

// Space settings (SP-*, MB-*, IV-*; plan section 5, step 7, phase 2): name, members with roles,
// former members, invites (owners), leave and delete. A personal space has only its name.

const inputClass =
  'h-9 rounded-lg border border-border-strong bg-surface-raised px-3 text-sm text-ink';
const sectionClass = 'mt-10 flex flex-col gap-4';
const h2Class = 'text-[17px] font-semibold text-ink';

export const inviteStatusLabel: Record<Invite['status'], string> = {
  pending: 'Pending',
  used: 'Accepted',
  expired: 'Expired',
  revoked: 'Revoked',
};

export function SpaceSettingsPage() {
  const { spaceId = '' } = useParams();
  const spaces = useSpaces();
  const space = spaces.data?.find((s) => s.id === spaceId);
  if (!space) return null;
  const owner = space.role === 'owner';
  return (
    <Page width="narrow">
      <PageHeader title="Space settings" />
      <NameSection spaceId={spaceId} name={space.name} version={space.version} owner={owner} />
      {space.isPersonal ? (
        <p className="mt-8 text-sm text-muted">
          Personal spaces can’t be shared. Create a new space to work with others. Your personal
          space can’t be deleted.
        </p>
      ) : (
        <>
          <MembersSection spaceId={spaceId} owner={owner} />
          {owner && <InvitesSection spaceId={spaceId} />}
          <DangerSection spaceId={spaceId} name={space.name} owner={owner} />
        </>
      )}
    </Page>
  );
}

function NameSection({
  spaceId,
  name,
  version,
  owner,
}: {
  spaceId: string;
  name: string;
  version: number;
  owner: boolean;
}) {
  const id = useId();
  const rename = useRenameSpace(spaceId);
  const [draft, setDraft] = useState(name);
  const [seen, setSeen] = useState(name);
  if (seen !== name) {
    setSeen(name);
    setDraft(name);
  }
  const t = draft.trim();
  return (
    <section aria-labelledby={`${id}-h`} className="flex flex-col gap-2">
      <h2 id={`${id}-h`} className={h2Class}>
        Name
      </h2>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (t && t !== name) rename.mutate({ name: t, baseVersion: version });
        }}
      >
        <label htmlFor={id} className="sr-only">
          Space name
        </label>
        <input
          id={id}
          value={draft}
          maxLength={100}
          readOnly={!owner}
          onChange={(e) => setDraft(e.target.value)}
          className={`${inputClass} min-w-0 flex-1`}
        />
        {owner && (
          <Button type="submit" size="sm" disabled={!t || t === name || rename.isPending}>
            Rename
          </Button>
        )}
      </form>
      {!owner && <p className="text-xs text-muted">Only owners can rename the space.</p>}
    </section>
  );
}

function MembersSection({ spaceId, owner }: { spaceId: string; owner: boolean }) {
  const me = useMe();
  const members = useMembers(spaceId);
  const [showFormer, setShowFormer] = useState(false);
  const former = useFormerMembers(spaceId, showFormer);
  const actions = useMemberActions(spaceId);
  const [removing, setRemoving] = useState<Member | null>(null);
  return (
    <section aria-labelledby="members-h" className={sectionClass}>
      <h2 id="members-h" className={h2Class}>
        Members
      </h2>
      {members.isPending ? (
        <p aria-busy="true" className="text-muted">
          Loading…
        </p>
      ) : members.isError ? (
        <p role="alert">Couldn’t load the members.</p>
      ) : (
        <ul
          aria-label="Members"
          className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
        >
          {members.data.map((m) => {
            const self = m.userId === me.data?.id;
            return (
              <li key={m.userId} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <Avatar name={m.name} url={m.avatarUrl} />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">
                    {m.name}
                    {self && <span className="text-muted"> (you)</span>}
                  </span>
                  <span className="truncate text-xs text-muted">{m.email}</span>
                </div>
                {owner ? (
                  <select
                    aria-label={`Role of ${m.name}`}
                    value={m.role}
                    onChange={(e) =>
                      actions.setRole.mutate({
                        userId: m.userId,
                        role: e.target.value as SpaceRole,
                      })
                    }
                    className={inputClass}
                  >
                    {(['owner', 'editor', 'viewer'] as const).map((r) => (
                      <option key={r} value={r}>
                        {roleLabel[r]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-muted">{roleLabel[m.role]}</span>
                )}
                {owner && !self && (
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove ${m.name}`}
                    onClick={() => setRemoving(m)}
                  >
                    Remove
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div>
        <Button
          size="sm"
          variant="ghost"
          aria-expanded={showFormer}
          onClick={() => setShowFormer(!showFormer)}
        >
          {showFormer ? 'Hide former members' : 'Show former members'}
        </Button>
      </div>
      {showFormer &&
        (former.isPending ? (
          <p aria-busy="true" className="text-muted">
            Loading…
          </p>
        ) : former.isError ? (
          <p role="alert">Couldn’t load the former members.</p>
        ) : former.data.length === 0 ? (
          <p className="text-sm text-muted">No former members.</p>
        ) : (
          <ul aria-label="Former members" className="flex flex-col gap-1 text-sm">
            {former.data.map((f) => (
              <li key={f.userId} className="flex items-center gap-3">
                <Avatar name={f.name} url={f.avatarUrl} />
                <span className="flex-1">{f.name}</span>
                <span className="text-xs text-muted">Left {formatStamp(f.leftAt)}</span>
              </li>
            ))}
          </ul>
        ))}
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : 'Remove member?'}
        description="They lose access to this space at once. You can invite them again later."
        confirmLabel="Remove"
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) actions.remove.mutate({ userId: removing.userId, name: removing.name });
          setRemoving(null);
        }}
      />
    </section>
  );
}

function InvitesSection({ spaceId }: { spaceId: string }) {
  const id = useId();
  const invites = useInvites(spaceId);
  const { create, revoke } = useInviteActions(spaceId);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<InviteRole>('editor');
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const list = itemsOf<Invite>(invites.data);
  return (
    <section aria-labelledby="invites-h" className={sectionClass}>
      <h2 id="invites-h" className={h2Class}>
        Invites
      </h2>
      <form
        aria-label="New invite"
        className="flex flex-wrap items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          setLink(null);
          create.mutate(
            { email: email.trim(), role },
            {
              onSuccess: (r) => {
                setLink(r.url);
                setEmail('');
              },
              onError: (err) =>
                setError(
                  err instanceof ApiError && err.status === 400
                    ? 'Enter a valid email address.'
                    : peopleErrorText(err),
                ),
            },
          );
        }}
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm">
          Email
          <input
            id={`${id}-email`}
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={inputClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Role
          <select
            aria-label="Invite role"
            value={role}
            onChange={(e) => setRole(e.target.value as InviteRole)}
            className={inputClass}
          >
            <option value="editor">Editor</option>
            <option value="viewer">Viewer</option>
          </select>
        </label>
        <Button type="submit" size="sm" disabled={create.isPending || email.trim() === ''}>
          Create invite link
        </Button>
      </form>
      <p className="text-xs text-muted">The link works once, for that email, for 7 days.</p>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {link && (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-raised p-3">
          <span className="text-sm">Copy the link now — it is shown only once.</span>
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Invite link"
              readOnly
              value={link}
              className={`${inputClass} min-w-0 flex-1`}
            />
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                void navigator.clipboard
                  ?.writeText(link)
                  .then(() => showToast('Link copied'))
                  .catch(() =>
                    showToast('Couldn’t copy. Select the link and copy it.', { tone: 'error' }),
                  )
              }
            >
              <Copy aria-hidden="true" />
              Copy link
            </Button>
          </div>
        </div>
      )}
      {invites.isPending ? (
        <p aria-busy="true" className="text-muted">
          Loading…
        </p>
      ) : invites.isError ? (
        <p role="alert">Couldn’t load the invites.</p>
      ) : list.length === 0 ? (
        <p className="text-sm text-muted">No invites yet.</p>
      ) : (
        <ul
          aria-label="Invites"
          className="flex flex-col divide-y divide-border rounded-xl border border-border-card bg-surface-raised"
        >
          {list.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate">{i.email ?? 'Deleted user'}</span>
              <span className="text-muted">{roleLabel[i.role]}</span>
              <span className="rounded-full border border-border-strong px-2 py-0.5 text-xs">
                {inviteStatusLabel[i.status]}
              </span>
              <span className="text-xs text-muted">
                {i.status === 'pending'
                  ? `Expires ${formatStamp(i.expiresAt)}`
                  : formatStamp(i.createdAt)}
              </span>
              {i.status === 'pending' && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={`Revoke invite for ${i.email ?? ''}`}
                  onClick={() => revoke.mutate(i.id)}
                >
                  Revoke
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <LoadMore
        hasMore={invites.hasNextPage}
        loading={invites.isFetchingNextPage}
        onLoad={() => void invites.fetchNextPage()}
      />
    </section>
  );
}

function DangerSection({
  spaceId,
  name,
  owner,
}: {
  spaceId: string;
  name: string;
  owner: boolean;
}) {
  const me = useMe();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { leave } = useMemberActions(spaceId);
  const del = useDeleteSpace(spaceId);
  const [asking, setAsking] = useState<'leave' | 'delete' | null>(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const home = () => {
    void qc.invalidateQueries({ queryKey: spacesKey });
    void navigate(`/s/${me.data?.personalSpaceId ?? ''}/inbox`);
  };
  const close = () => {
    setAsking(null);
    setTyped('');
    setError(null);
  };
  return (
    <section aria-labelledby="danger-h" className={sectionClass}>
      <h2 id="danger-h" className={h2Class}>
        Leave or delete
      </h2>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => setAsking('leave')}>
          Leave space
        </Button>
        {owner && (
          <Button variant="destructive" onClick={() => setAsking('delete')}>
            Delete space
          </Button>
        )}
      </div>
      <ConfirmDialog
        open={asking === 'leave'}
        title={`Leave ${name}?`}
        description="You lose access at once. An owner can invite you again."
        confirmLabel="Leave"
        destructive
        error={error}
        pending={leave.isPending}
        onCancel={close}
        onConfirm={() =>
          leave.mutate(me.data?.id ?? '', {
            onSuccess: () => {
              close();
              showToast(`You left ${name}`);
              home();
            },
            onError: (e) => setError(peopleErrorText(e)),
          })
        }
      />
      <ConfirmDialog
        open={asking === 'delete'}
        title={`Delete ${name}?`}
        description="The space and everything in it go to the trash for 30 days; every member loses access. Type the space name to confirm."
        confirmLabel="Delete space"
        destructive
        disabled={typed !== name}
        error={error}
        pending={del.isPending}
        onCancel={close}
        onConfirm={() =>
          del.mutate(undefined, {
            onSuccess: () => {
              close();
              showToast(`${name} moved to Trash`);
              home();
            },
            onError: (e) => setError(peopleErrorText(e)),
          })
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          Space name
          <input value={typed} onChange={(e) => setTyped(e.target.value)} className={inputClass} />
        </label>
      </ConfirmDialog>
    </section>
  );
}
