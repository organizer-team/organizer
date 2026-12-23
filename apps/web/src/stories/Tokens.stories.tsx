import {
  colorTokenNames,
  colors,
  radii,
  spacing,
  styles,
  themes,
  typeScale,
} from '@organizer/tokens';
import type { Meta, StoryObj } from '@storybook/react-vite';

const meta: Meta = { title: 'Foundation/Tokens', parameters: { layout: 'padded' } };
export default meta;

/** Swatches of every colour token in all four combinations (each panel sets its own attributes). */
export const Colours: StoryObj = {
  render: () => (
    <div className="grid gap-6 lg:grid-cols-2">
      {styles.flatMap((style) =>
        themes.map((theme) => (
          <section
            key={`${style}-${theme}`}
            data-theme={theme}
            data-style={style}
            aria-label={`${style} ${theme}`}
            className="rounded-lg border border-border bg-surface p-4 text-ink"
          >
            <h2 className="font-heading text-xl font-semibold text-heading capitalize">
              {style} · {theme}
            </h2>
            <ul className="mt-3 grid grid-cols-2 gap-2">
              {colorTokenNames.map((name) => (
                <li key={name} className="flex items-center gap-2 text-sm">
                  <span
                    aria-hidden="true"
                    className="size-6 shrink-0 rounded-sm border border-border-strong"
                    style={{ backgroundColor: `var(--${name})` }}
                  />
                  <span>{name}</span>
                  <code className="text-xs text-muted">{colors[style][theme][name]}</code>
                </li>
              ))}
            </ul>
          </section>
        )),
      )}
    </div>
  ),
};

export const TypeScale: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-3 bg-surface text-ink">
      {Object.entries(typeScale).map(([name, { size, lineHeight }]) => (
        <p key={name} style={{ fontSize: size, lineHeight: `${lineHeight}px` }}>
          <span className="font-heading">{name}</span> · {size}/{lineHeight} · The quick brown fox
        </p>
      ))}
    </div>
  ),
};

export const RadiiAndSpacing: StoryObj = {
  render: () => (
    <div className="flex flex-col gap-6 bg-surface text-ink">
      <div className="flex flex-wrap gap-4">
        {Object.entries(radii).map(([name, value]) => (
          <div key={name} className="flex flex-col items-center gap-1 text-sm">
            <span
              aria-hidden="true"
              className="size-16 border-2 border-border-strong bg-surface-raised"
              style={{ borderRadius: value }}
            />
            {name} ({value === 9999 ? 'full' : `${value}px`})
          </div>
        ))}
      </div>
      <ul className="flex flex-col gap-2">
        {Object.entries(spacing).map(([name, value]) => (
          <li key={name} className="flex items-center gap-3 text-sm">
            <span className="w-16">{name}</span>
            <span aria-hidden="true" className="h-3 bg-primary" style={{ width: value }} />
            {value}px
          </li>
        ))}
      </ul>
    </div>
  ),
};
