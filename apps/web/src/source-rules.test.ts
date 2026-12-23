// @vitest-environment node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { STYLE_KEY, THEME_KEY } from './lib/appearance.ts';

const srcDir = import.meta.dirname;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

describe('source rules', () => {
  it('has no hex colour literals in src (use the token utilities)', () => {
    const hex = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b/;
    const offenders = files(srcDir)
      .filter((f) => /\.(tsx?|css|mdx)$/.test(f) && !f.endsWith('source-rules.test.ts'))
      .flatMap((f) =>
        readFileSync(f, 'utf8')
          .split('\n')
          .map((line, i) => [line, i] as const)
          .filter(([line]) => hex.test(line))
          .map(([line, i]) => `${f}:${i + 1}: ${line.trim()}`),
      );
    expect(offenders).toEqual([]);
  });

  it('the no-flash script in index.html uses the storage keys of appearance.ts', () => {
    const html = readFileSync(join(srcDir, '..', 'index.html'), 'utf8');
    expect(html).toContain(`localStorage.getItem('${THEME_KEY}')`);
    expect(html).toContain(`localStorage.getItem('${STYLE_KEY}')`);
  });
});
