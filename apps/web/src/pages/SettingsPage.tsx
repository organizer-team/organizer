import { ApiError, type DateFormat, type TimeFormat } from '@organizer/shared';
import { useDocumentTitle } from '../lib/document-title.ts';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, Navigate, NavLink, useParams } from 'react-router';
import { useMe, useUpdateMe } from '../api/hooks.ts';
import { useDeleteMe, useDeletionCheck } from '../api/people.ts';
import { Avatar } from '../components/Avatar.tsx';
import { ConfirmDialog } from '../components/ui/confirm.tsx';
import { useSession } from '../auth/session.tsx';
import { config } from '../config.ts';
import { Button } from '../components/ui/button.tsx';
import { SignOutButton } from '../components/SignOutButton.tsx';
import { useAppearance, type StylePreference, type ThemePreference } from '../lib/appearance.ts';
import { useInboxConfirmSuppressed } from '../lib/send-to-prefs.ts';
import { useMediaQuery } from '../lib/sidebar.ts';
import { cn } from '../lib/utils.ts';
import { Page } from '../components/Page.tsx';
import { PageHeader } from './PageHeader.tsx';
import { Radio, TextInput } from '../components/ui/field.tsx';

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
            <Radio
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
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold text-ink">{me.data.email}</span>
          <span className="text-sm text-muted">
            Photo and email come from your sign-in provider
          </span>
        </span>
      </div>
      <label htmlFor={id} className="flex flex-col gap-1 text-sm font-medium">
        Display name in Organizer
        <TextInput
          id={id}
          className="font-normal"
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
        />
      </label>
      <p className="text-xs text-muted">
        Leave it empty to use the name from your sign-in account.
      </p>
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
            <TextInput type="email" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
        )}
      </div>
    </ConfirmDialog>
  );
}

/** The settings sections (WSettings.dc.html), each with its own route `/settings/<id>`. */
export const settingsSections = [
  { id: 'profile', label: 'Profile' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'account', label: 'Account' },
  { id: 'about', label: 'About' },
] as const;
export type SettingsSectionId = (typeof settingsSections)[number]['id'];

const card =
  'flex max-w-[720px] flex-col gap-6 rounded-xl border border-border-card bg-surface-raised p-5';

function AppearanceSection() {
  const { theme, style } = useAppearance();
  const update = useUpdateMe();
  const [inboxConfirmSuppressed, setInboxConfirmSuppressed] = useInboxConfirmSuppressed();
  const setTheme = (value: ThemePreference) => update.mutate({ preferences: { theme: value } });
  const setStyle = (value: StylePreference) => update.mutate({ preferences: { style: value } });
  return (
    <section aria-labelledby="appearance" className={card}>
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
          { value: 'calm', label: 'Calm · default' },
          { value: 'vivid', label: 'Vivid' },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-medium text-ink">Confirm moving items back to Inbox</span>
          <span className="text-xs text-muted">
            {inboxConfirmSuppressed
              ? 'Skipped on this device (“Don’t ask again” is on).'
              : 'You will be asked before moving filed items back to the Inbox.'}
          </span>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!inboxConfirmSuppressed}
          onClick={() => setInboxConfirmSuppressed(false)}
        >
          Ask again
        </Button>
      </div>
      {update.isError && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t save the change. Try again.
        </p>
      )}
    </section>
  );
}

function CalendarSection() {
  const me = useMe();
  const weekStart = me.data?.preferences.weekStart ?? 'monday';
  const dateFormat: DateFormat = me.data?.preferences.dateFormat ?? 'dmy';
  const timeFormat: TimeFormat = me.data?.preferences.timeFormat ?? '24h';
  const update = useUpdateMe();
  return (
    <section aria-labelledby="calendar" className={card}>
      <h2 id="calendar" className="text-[17px] font-semibold text-ink">
        Calendar
      </h2>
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
      <Choice<DateFormat>
        legend="Date format"
        name="dateFormat"
        value={dateFormat}
        onChange={(value) => update.mutate({ preferences: { dateFormat: value } })}
        options={[
          { value: 'dmy', label: 'DMY (18 Dec)' },
          { value: 'mdy', label: 'MDY (Dec 18)' },
          { value: 'iso', label: 'ISO (2026-12-18)' },
        ]}
      />
      <Choice<TimeFormat>
        legend="Time format"
        name="timeFormat"
        value={timeFormat}
        onChange={(value) => update.mutate({ preferences: { timeFormat: value } })}
        options={[
          { value: '24h', label: '24-hour (14:05)' },
          { value: '12h', label: '12-hour (2:05 PM)' },
        ]}
      />
      {update.isError && (
        <p role="alert" className="text-sm text-danger">
          Couldn&apos;t save the change. Try again.
        </p>
      )}
    </section>
  );
}

function AccountSection() {
  const session = useSession();
  const [deleting, setDeleting] = useState(false);
  return (
    <section aria-labelledby="account" className={cn(card, 'gap-4')}>
      <h2 id="account" className="text-[17px] font-semibold text-ink">
        Account
      </h2>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm text-ink">Sign out on this device</span>
        <SignOutButton variant="secondary" onSignOut={() => session.signOut()} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm text-ink">Sign out everywhere</span>
          <span className="text-sm text-muted">
            Signs out here, then opens your sign-in account’s Applications page, where you can end
            Organizer’s sessions on your other devices.
          </span>
        </div>
        <SignOutButton variant="secondary" onSignOut={() => session.signOutEverywhere()}>
          Sign out everywhere
        </SignOutButton>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <span className="text-sm text-ink">Delete your account and your personal space</span>
        <Button variant="danger" onClick={() => setDeleting(true)}>
          Delete account
        </Button>
      </div>
      <DeleteAccountDialog open={deleting} onClose={() => setDeleting(false)} />
    </section>
  );
}

function AboutSection() {
  return (
    <section aria-labelledby="about" className={cn(card, 'gap-4')}>
      <h2 id="about" className="text-[17px] font-semibold text-ink">
        About
      </h2>
      <p className="text-sm text-muted">
        Organizer {config.appVersion} ·{' '}
        <Link to="/privacy" className="text-primary underline">
          Privacy
        </Link>{' '}
        ·{' '}
        <Link to="/terms" className="text-primary underline">
          Terms
        </Link>
      </p>
    </section>
  );
}

const sectionViews: Record<SettingsSectionId, () => React.JSX.Element | null> = {
  profile: ProfileSection,
  appearance: AppearanceSection,
  calendar: CalendarSection,
  account: AccountSection,
  about: AboutSection,
};

function SectionNav({ list }: { list?: boolean }) {
  return (
    <nav
      aria-label="Settings sections"
      className={cn('flex flex-col gap-0.5 text-sm', !list && 'w-[180px] shrink-0')}
    >
      {settingsSections.map((s) => (
        <NavLink
          key={s.id}
          to={`/settings/${s.id}`}
          className={({ isActive }) =>
            cn(
              'flex min-h-11 items-center rounded-lg px-2.5 text-ink no-underline hover:bg-surface-raised',
              isActive && 'bg-surface-raised font-semibold text-primary shadow-sm',
              list && 'border-b border-border',
            )
          }
        >
          {s.label}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * `/settings`: from 768 px redirects to the first section; below it shows the section list
 * (WSettings.dc.html, D).
 */
export function SettingsIndex() {
  const wide = useMediaQuery('(min-width: 768px)');
  if (wide) return <Navigate to="/settings/profile" replace />;
  return (
    <Page width="wide">
      <PageHeader title="Profile &amp; settings" />
      <SectionNav list />
    </Page>
  );
}

/**
 * Profile & settings (`/settings/:section`): a left section navigation (Profile, Appearance (ST-03,
 * ST-11), Calendar (week start), Account (sign out, delete), About (version)); below 768 px only the
 * section with "‹ Back" to the list. Changes are saved with `PATCH /api/me` (optimistic).
 */
export function SettingsPage() {
  useDocumentTitle('Settings');
  const { section } = useParams();
  const wide = useMediaQuery('(min-width: 768px)');
  const entry = settingsSections.find((s) => s.id === section);
  if (!entry) return <Navigate to="/settings/profile" replace />;
  const View = sectionViews[entry.id];
  return (
    <Page width="wide">
      <PageHeader
        title="Profile &amp; settings"
        before={
          wide ? undefined : (
            <Link
              to="/settings"
              className="mb-2 inline-flex min-h-11 items-center text-sm text-primary"
            >
              ‹ Back
            </Link>
          )
        }
      />
      <div className="flex flex-wrap items-start gap-8">
        {wide && <SectionNav />}
        <div className="min-w-0 flex-1">
          <View />
        </div>
      </div>
    </Page>
  );
}
