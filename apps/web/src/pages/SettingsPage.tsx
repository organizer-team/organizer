import { ApiError } from '@organizer/shared';
import { useEffect, useId, useRef, useState } from 'react';
import { useMe, useUpdateMe } from '../api/hooks.ts';
import { useDeleteMe, useDeletionCheck } from '../api/people.ts';
import { Avatar } from '../components/Avatar.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { useSession } from '../auth/session.tsx';
import { config } from '../config.ts';
import { Button } from '../components/ui/button.tsx';
import { useAppearance, type StylePreference, type ThemePreference } from '../lib/appearance.ts';
import { PageHeader } from './PageHeader.tsx';

function Choice<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="pb-2 text-sm font-medium">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border-strong bg-surface-raised px-4 has-checked:border-primary has-checked:text-primary has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus-ring"
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="accent-primary focus:outline-none"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Display name, saved 600 ms after typing stops and on blur; empty = the sign-in name (null). */
export function ProfileSection() {
  const id = useId();
  const me = useMe();
  const update = useUpdateMe();
  const stored = me.data?.customName ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? stored;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sent = useRef<string | null>(null);
  const save = (v: string) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const t = v.trim();
    // the same value already saved or on its way (debounce then blur): nothing to send
    if (t === (sent.current ?? stored.trim())) return;
    sent.current = t;
    update.mutate(
      { displayName: t === '' ? null : t },
      {
        onSuccess: () => setDraft(null),
        onError: () => {
          sent.current = null;
        },
      },
    );
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  if (!me.data) return null;
  return (
    <section
      aria-labelledby="profile"
      className="flex max-w-[720px] flex-col gap-4 rounded-xl border border-border-card bg-surface-raised p-5"
    >
      <h2 id="profile" className="text-[17px] font-semibold text-ink">
        Profile
      </h2>
      <div className="flex items-center gap-3">
        <Avatar
          name={me.data.name}
          url={me.data.avatarUrl}
          className="bg-accent-solid text-on-accent"
        />
        <span className="text-sm text-muted">Your picture comes from your sign-in account.</span>
      </div>
      <label htmlFor={id} className="flex flex-col gap-1 text-sm font-medium">
        Display name
        <input
          id={id}
          value={value}
          maxLength={100}
          placeholder={me.data.name}
          onChange={(e) => {
            const v = e.target.value;
            setDraft(v);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => save(v), 600);
          }}
          onBlur={() => save(value)}
          className="rounded-md border border-border-strong bg-surface px-2 py-1 font-normal text-ink"
        />
      </label>
      <p className="text-xs text-muted">
        Leave it empty to use the name from your sign-in account.
      </p>
      <div className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Email</span>
        <span className="text-muted">{me.data.email}</span>
      </div>
    </section>
  );
}

/** Delete account (AC-*): explanation and blocking spaces → type the email → `DELETE /api/me` → Keycloak. */
export function DeleteAccountDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const me = useMe();
  const check = useDeletionCheck(open);
  const del = useDeleteMe();
  const session = useSession();
  const [typed, setTyped] = useState('');
  const email = me.data?.email ?? '';
  const blocked = check.data ?? [];
  const err = del.error;
  const error =
    err instanceof ApiError && err.code === 'email_mismatch'
      ? 'The email doesn’t match your account.'
      : err instanceof ApiError && err.code === 'sole_owner'
        ? 'You are the only owner of a shared space. Make someone else an owner or delete it first.'
        : err
          ? 'Couldn’t delete the account. Try again.'
          : null;
  return (
    <ConfirmDialog
      open={open}
      title="Delete your account?"
      confirmLabel="Delete account"
      destructive
      pending={del.isPending}
      disabled={
        check.isPending || blocked.length > 0 || typed.toLowerCase() !== email.toLowerCase()
      }
      error={error}
      onCancel={() => {
        setTyped('');
        del.reset();
        onClose();
      }}
      onConfirm={() =>
        del.mutate(typed, {
          onSuccess: () => void session.deleteAccount(),
        })
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>
          Your personal space and everything in it are deleted. You leave every shared space; what
          you wrote there stays and shows “Deleted user”. This can’t be undone. Then your sign-in
          account is deleted on the sign-in page.
        </p>
        {check.isPending ? (
          <p aria-busy="true" className="text-muted">
            Checking your spaces…
          </p>
        ) : check.isError ? (
          <p role="alert">Couldn’t check your spaces. Try again.</p>
        ) : blocked.length > 0 ? (
          <div role="alert" className="flex flex-col gap-1">
            <p>
              You are the only owner of these shared spaces. Make someone else an owner, or delete
              them, first:
            </p>
            <ul aria-label="Spaces you alone own" className="list-disc pl-5">
              {blocked.map((s) => (
                <li key={s.id}>{s.name}</li>
              ))}
            </ul>
          </div>
        ) : (
          <label className="flex flex-col gap-1">
            Type your email ({email}) to confirm
            <input
              type="email"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="rounded-md border border-border-strong bg-surface px-2 py-1 text-ink"
            />
          </label>
        )}
      </div>
    </ConfirmDialog>
  );
}

/**
 * Profile & settings: Profile (display name, avatar, email), Appearance (ST-03, ST-11), Week starts on (the Calendar) and Sign
 * out. Theme and Style are saved
 * with `PATCH /api/me` (optimistic; rolled back when it fails).
 */
export function SettingsPage() {
  const { theme, style } = useAppearance();
  const me = useMe();
  const weekStart = me.data?.preferences.weekStart ?? 'monday';
  const update = useUpdateMe();
  const session = useSession();
  const [deleting, setDeleting] = useState(false);
  const setTheme = (value: ThemePreference) => update.mutate({ preferences: { theme: value } });
  const setStyle = (value: StylePreference) => update.mutate({ preferences: { style: value } });
  return (
    <>
      <PageHeader title="Profile &amp; settings" />
      <ProfileSection />
      <section
        aria-labelledby="appearance"
        className="mt-5 flex max-w-[720px] flex-col gap-6 rounded-xl border border-border-card bg-surface-raised p-5"
      >
        <h2 id="appearance" className="text-[17px] font-semibold text-ink">
          Appearance
        </h2>
        <Choice<ThemePreference>
          legend="Theme"
          name="theme"
          value={theme}
          onChange={setTheme}
          options={[
            { value: 'light', label: 'Light' },
            { value: 'dark', label: 'Dark' },
            { value: 'system', label: 'System' },
          ]}
        />
        <Choice<StylePreference>
          legend="Style"
          name="style"
          value={style}
          onChange={setStyle}
          options={[
            { value: 'calm', label: 'Calm' },
            { value: 'vivid', label: 'Vivid' },
          ]}
        />
        <Choice<'monday' | 'sunday' | 'saturday'>
          legend="Week starts on"
          name="weekStart"
          value={weekStart}
          onChange={(value) => update.mutate({ preferences: { weekStart: value } })}
          options={[
            { value: 'monday', label: 'Monday' },
            { value: 'sunday', label: 'Sunday' },
            { value: 'saturday', label: 'Saturday' },
          ]}
        />
        {update.isError && (
          <p role="alert" className="text-sm text-danger">
            Couldn&apos;t save the change. Try again.
          </p>
        )}
      </section>
      <section
        aria-labelledby="account"
        className="mt-5 flex max-w-[720px] flex-col gap-4 rounded-xl border border-border-card bg-surface-raised p-5"
      >
        <h2 id="account" className="text-[17px] font-semibold text-ink">
          Account
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void session.signOut()}>
            Sign out everywhere
          </Button>
          <Button variant="destructive" onClick={() => setDeleting(true)}>
            Delete account
          </Button>
        </div>
        <p className="text-xs text-muted">Sign out ends your sign-in session in every tab.</p>
        <DeleteAccountDialog open={deleting} onClose={() => setDeleting(false)} />
      </section>
      <p className="mt-10 text-xs text-muted">Version {config.appVersion}</p>
    </>
  );
}
