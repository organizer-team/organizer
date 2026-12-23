# @organizer/tokens

The design tokens shared by the web app (and later the Expo app through NativeWind): one TypeScript
source (`src/colors.ts`, `src/scale.ts`).

- Colours: semantic tokens in four combinations, Style `calm` (default) | `vivid` × Theme `light` |
  `dark`, built on the brand palette "Dusk sail". Plain values are exported (`colors[style][theme]`).
- Radii, spacing, font families (Inter, Brygada 1918) and the type scale.
- `tokens.css` (committed, generated): the CSS variables, colours scoped by
  `[data-theme][data-style]` on `<html>`. Regenerate after any change with
  `pnpm --filter @organizer/tokens generate`; a test fails when it drifts.
- `theme.css` (committed, generated): the Tailwind v4 `@theme` mapping (`bg-surface`, `text-ink`,
  `rounded-md`, `font-heading`, …); Tailwind's default palette is removed.
- Contrast check: `pnpm --filter @organizer/tokens test` checks every pair in `contrastPairs`
  (`src/contrast.ts`) in all four combinations: 4.5:1 for text, 3:1 for UI parts (control borders,
  focus rings, status dots, accent marks).
