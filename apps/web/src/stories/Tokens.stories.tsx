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

type Style = (typeof styles)[number];
type Theme = (typeof themes)[number];

/**
 * Swatches of every colour token in one style and theme (the panel sets its own attributes). One
 * story per combination: the single story of all four panels (140 swatches, every one checked by
 * axe's colour-contrast rule) was the slowest story and timed out at 15 s under load (2026-12-30).
 */
function Swatches({ style, theme }: { style: Style; theme: Theme }) {
  return (
    <section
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
  );
}

const colours = (style: Style, theme: Theme): StoryObj => ({
  render: () => <Swatches style={style} theme={theme} />,
});

export const ColoursCalmLight = colours('calm', 'light');
export const ColoursCalmDark = colours('calm', 'dark');
export const ColoursVividLight = colours('vivid', 'light');
export const ColoursVividDark = colours('vivid', 'dark');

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
