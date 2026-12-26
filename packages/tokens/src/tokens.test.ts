import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collaboratorColors, colorTokenNames, colors, styles, themes } from './colors.ts';
import { contrastPairs, contrastRatio, decorativeTokens } from './contrast.ts';
import { toCss, toTailwindTheme } from './css.ts';

const combos = styles.flatMap((style) => themes.map((theme) => [style, theme] as const));

describe('contrast', () => {
  for (const [style, theme] of combos) {
    for (const pair of contrastPairs) {
      it(`${style} ${theme}: ${pair.fg} on ${pair.bg} >= ${pair.min} (${pair.use})`, () => {
        const set = colors[style][theme];
        expect(contrastRatio(set[pair.fg], set[pair.bg])).toBeGreaterThanOrEqual(pair.min);
      });
    }
  }

  it('checks every colour token, except the decorative borders', () => {
    const checked = new Set(contrastPairs.flatMap((p) => [p.fg, p.bg]));
    const unchecked = colorTokenNames.filter((n) => !checked.has(n));
    expect(unchecked.sort()).toEqual([...decorativeTokens].sort());
  });

  it('computes WCAG ratios', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 5);
    expect(contrastRatio('#FFFFFF', '#FFFFFF')).toBe(1);
  });
});

describe('tokens', () => {
  it('defines every token as #RRGGBB in every combination', () => {
    for (const [style, theme] of combos) {
      for (const name of colorTokenNames) {
        expect(colors[style][theme][name]).toMatch(/^#[0-9A-F]{6}$/);
      }
    }
  });

  it('tokens.css and theme.css are up to date (run pnpm --filter @organizer/tokens generate)', () => {
    const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    expect(read('tokens.css')).toBe(toCss());
    expect(read('theme.css')).toBe(toTailwindTheme());
  });
});

describe('collaborator colours', () => {
  for (const [style, theme] of combos) {
    it(`${style} ${theme}: carets 3:1 on surfaces, labels 4.5:1 with white or black text`, () => {
      const set = colors[style][theme];
      for (const c of collaboratorColors[theme]) {
        expect(c).toMatch(/^#[0-9A-F]{6}$/);
        expect(contrastRatio(c, set.surface)).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(c, set['surface-raised'])).toBeGreaterThanOrEqual(3);
        const label = Math.max(contrastRatio(c, '#FFFFFF'), contrastRatio(c, '#000000'));
        expect(label).toBeGreaterThanOrEqual(4.5);
      }
    });
  }
});
