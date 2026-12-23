import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toCss, toTailwindTheme } from '../src/css.ts';

for (const [file, content] of [
  ['tokens.css', toCss()],
  ['theme.css', toTailwindTheme()],
] as const) {
  const target = fileURLToPath(new URL(`../${file}`, import.meta.url));
  writeFileSync(target, content);
  console.log(`Wrote ${target}`);
}
