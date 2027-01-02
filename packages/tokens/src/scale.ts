/** Corner radii in px. */
export const radii = { sm: 4, md: 8, lg: 12, xl: 16, full: 9999 } as const;

/** Spacing scale in px (Tailwind's 4 px step: `p-1` = 4 px … `p-16` = 64 px). */
export const spacing = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
} as const;
export const spacingUnit = 4;

/** Font families: Inter for the UI, Brygada 1918 for headings and the wordmark, JetBrains Mono for code/shortcuts. */
export const fontFamilies = {
  sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
  heading: ['"Brygada 1918"', 'ui-serif', 'Georgia', 'serif'],
  mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
} as const;

/** Type scale: font size and line height in px. */
export const typeScale = {
  xs: { size: 12, lineHeight: 16 },
  sm: { size: 14, lineHeight: 20 },
  base: { size: 16, lineHeight: 24 },
  lg: { size: 18, lineHeight: 28 },
  xl: { size: 20, lineHeight: 28 },
  '2xl': { size: 24, lineHeight: 32 },
  '3xl': { size: 30, lineHeight: 36 },
  '4xl': { size: 36, lineHeight: 40 },
} as const;
