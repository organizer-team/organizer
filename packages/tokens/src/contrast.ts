import { calendarColorNames, taskStatusCategories, type ColorToken } from './colors.ts';

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2 relative luminance of a `#RRGGBB` colour. */
export function luminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Not a #RRGGBB colour: ${hex}`);
  const [r, g, b] = [m[1], m[2], m[3]].map((h) => channel(parseInt(h as string, 16))) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2 contrast ratio (1–21). */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** A foreground/background pair the UI uses, with the minimum ratio it needs. */
export interface ContrastPair {
  fg: ColorToken;
  bg: ColorToken;
  min: 4.5 | 3;
  use: string;
}

const TEXT = 4.5;
const UI = 3;

/** Every pair the tokens are used for (checked in all four combinations). */
export const contrastPairs: readonly ContrastPair[] = [
  { fg: 'ink', bg: 'surface', min: TEXT, use: 'body text' },
  { fg: 'ink', bg: 'surface-raised', min: TEXT, use: 'card text' },
  { fg: 'muted', bg: 'surface', min: TEXT, use: 'secondary text' },
  { fg: 'muted', bg: 'surface-raised', min: TEXT, use: 'secondary text on cards' },
  { fg: 'heading', bg: 'surface', min: TEXT, use: 'page titles' },
  { fg: 'heading', bg: 'surface-raised', min: TEXT, use: 'card titles' },
  { fg: 'primary', bg: 'surface', min: TEXT, use: 'links, ghost and outline buttons' },
  { fg: 'primary', bg: 'surface-raised', min: TEXT, use: 'links on cards' },
  { fg: 'on-primary', bg: 'primary', min: TEXT, use: 'primary button label' },
  { fg: 'danger', bg: 'danger-bg', min: TEXT, use: 'error message' },
  { fg: 'danger', bg: 'surface', min: TEXT, use: 'destructive text' },
  { fg: 'success', bg: 'surface', min: TEXT, use: 'success text' },
  { fg: 'sidebar-ink', bg: 'sidebar', min: TEXT, use: 'sidebar entries' },
  {
    fg: 'sidebar-muted',
    bg: 'sidebar',
    min: TEXT,
    use: 'sidebar section labels, hints, space switcher border',
  },
  { fg: 'sidebar-active-ink', bg: 'sidebar-active-bg', min: TEXT, use: 'active sidebar entry' },
  { fg: 'on-accent', bg: 'accent-solid', min: TEXT, use: 'initials on a rose avatar' },
  { fg: 'sidebar-muted', bg: 'sidebar-field', min: TEXT, use: 'Search field in the sidebar' },
  { fg: 'sidebar-ink', bg: 'sidebar-field', min: TEXT, use: 'Search field icon, narrow top bar' },
  { fg: 'sidebar-ink', bg: 'sidebar-card', min: TEXT, use: 'space switcher card' },
  { fg: 'sidebar-muted', bg: 'sidebar-card', min: TEXT, use: 'space switcher role line' },
  { fg: 'sidebar-success', bg: 'sidebar', min: TEXT, use: 'Live status text' },
  { fg: 'sidebar-success', bg: 'sidebar', min: UI, use: 'Live status dot' },
  { fg: 'accent', bg: 'surface', min: UI, use: 'accent marks and icons' },
  { fg: 'accent', bg: 'surface-raised', min: UI, use: 'empty-state icons on cards' },
  { fg: 'border-strong', bg: 'surface', min: UI, use: 'control borders' },
  { fg: 'border-strong', bg: 'surface-raised', min: UI, use: 'control borders on cards' },
  { fg: 'on-primary-soft', bg: 'primary-soft', min: TEXT, use: 'selected toggle, task icon' },
  { fg: 'on-accent-soft', bg: 'accent-soft', min: TEXT, use: 'document icon, rose chip' },
  { fg: 'on-plum-soft', bg: 'plum-soft', min: TEXT, use: 'event and area icon, plum chip' },
  { fg: 'attention-ink', bg: 'attention', min: TEXT, use: 'In Inbox marker, Inbox · N strip' },
  { fg: 'focus-ring', bg: 'surface', min: UI, use: 'focus ring' },
  { fg: 'focus-ring', bg: 'surface-raised', min: UI, use: 'focus ring on cards' },
  { fg: 'sidebar-focus-ring', bg: 'sidebar', min: UI, use: 'focus ring in the sidebar' },
  ...taskStatusCategories.flatMap((cat): ContrastPair[] => [
    {
      fg: `status-${cat}`,
      bg: `status-${cat}-bg`,
      min: TEXT,
      use: `task status pill (${cat})`,
    },
    {
      fg: `status-${cat}`,
      bg: 'surface',
      min: UI,
      use: `task status dot/icon on surface (${cat})`,
    },
    {
      fg: `status-${cat}`,
      bg: 'surface-raised',
      min: UI,
      use: `task status dot/icon on card (${cat})`,
    },
  ]),
  ...calendarColorNames.flatMap((cal): ContrastPair[] => [
    {
      fg: `cal-${cal}`,
      bg: `cal-${cal}-bg`,
      min: TEXT,
      use: `calendar event chip (${cal})`,
    },
    {
      fg: `cal-${cal}`,
      bg: 'surface',
      min: UI,
      use: `calendar dot/bar on surface (${cal})`,
    },
    {
      fg: `cal-${cal}`,
      bg: 'surface-raised',
      min: UI,
      use: `calendar dot/bar on card (${cal})`,
    },
  ]),
];

/**
 * Tokens exempt from the contrast check: decorative borders only (dividers, card and sidebar edges;
 * WCAG 1.4.11 does not apply to them). Controls use `border-strong`, which is checked.
 */
export const decorativeTokens: readonly ColorToken[] = ['border', 'border-card', 'sidebar-border'];
