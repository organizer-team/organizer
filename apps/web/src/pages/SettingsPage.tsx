import { useMe, useUpdateMe } from '../api/hooks.ts';
import { useSession } from '../auth/session.tsx';
import { Button } from '../components/ui/button.tsx';
import { useAppearance, type StylePreference, type ThemePreference } from '../lib/appearance.ts';
import { PageTitle } from './PageHeader.tsx';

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

/**
 * Profile & settings placeholder: Appearance (ST-03, ST-11), Week starts on (the Calendar) and Sign
 * out. Theme and Style are saved
 * with `PATCH /api/me` (optimistic; rolled back when it fails).
 */
export function SettingsPage() {
  const { theme, style } = useAppearance();
  const me = useMe();
  const weekStart = me.data?.preferences.weekStart ?? 'monday';
  const update = useUpdateMe();
  const session = useSession();
  const setTheme = (value: ThemePreference) => update.mutate({ preferences: { theme: value } });
  const setStyle = (value: StylePreference) => update.mutate({ preferences: { style: value } });
  return (
    <>
      <PageTitle>Profile &amp; settings</PageTitle>
      <section aria-labelledby="appearance" className="mt-8 flex max-w-xl flex-col gap-6">
        <h2 id="appearance" className="font-heading text-xl font-semibold">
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
      <section aria-labelledby="account" className="mt-10 flex max-w-xl flex-col gap-4">
        <h2 id="account" className="font-heading text-xl font-semibold">
          Account
        </h2>
        <div>
          <Button variant="outline" onClick={() => void session.signOut()}>
            Sign out
          </Button>
        </div>
      </section>
    </>
  );
}
