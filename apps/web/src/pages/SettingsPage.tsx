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

/** Profile & settings placeholder: only Appearance for now (ST-03, ST-11). */
export function SettingsPage() {
  const { theme, style, setTheme, setStyle } = useAppearance();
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
      </section>
    </>
  );
}
