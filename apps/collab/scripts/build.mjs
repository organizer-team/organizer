// Bundles apps/collab and the workspace packages (@organizer/*) into dist/server.js.
// Third-party packages stay external; each one must be a production dependency of
// apps/collab so that `pnpm install --prod` of this app alone can run the bundle.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const appDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const readPkg = (file) => JSON.parse(readFileSync(file, 'utf8'));
const appPkg = readPkg(join(appDir, 'package.json'));
const isWorkspace = (name) => name.startsWith('@organizer/');

// Externals: third-party dependencies of apps/collab and of every bundled workspace package.
const externals = new Set();
const seen = new Set();
function collect(pkg, pkgDir) {
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    if (!isWorkspace(name)) {
      externals.add(name);
      continue;
    }
    if (seen.has(name)) continue;
    seen.add(name);
    // pnpm links each workspace dependency into the dependent's node_modules.
    const dir = join(pkgDir, 'node_modules', name);
    collect(readPkg(join(dir, 'package.json')), dir);
  }
}
collect(appPkg, appDir);

const appDeps = new Set(Object.keys(appPkg.dependencies ?? {}));
const missing = [...externals].filter((name) => !appDeps.has(name));
if (missing.length > 0) {
  console.error(
    `Build failed: bundled workspace packages need ${missing.join(', ')}, ` +
      'which must also be listed in apps/collab "dependencies" (same version).',
  );
  process.exit(1);
}

const result = await build({
  absWorkingDir: appDir,
  entryPoints: ['src/server.ts'],
  outfile: 'dist/server.js',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  // Subpath imports (e.g. 'pg/lib/x') stay external too.
  external: [...externals].flatMap((name) => [name, `${name}/*`]),
  metafile: true,
  logLevel: 'warning',
});

// Every bare import left in the bundle must be a declared production dependency.
const imported = new Set();
for (const output of Object.values(result.metafile.outputs)) {
  for (const imp of output.imports) {
    if (!imp.external || imp.path.startsWith('node:')) continue;
    const parts = imp.path.split('/');
    imported.add(imp.path.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
  }
}
const undeclared = [...imported].filter((name) => !appDeps.has(name));
if (undeclared.length > 0) {
  console.error(`Build failed: the bundle imports undeclared packages: ${undeclared.join(', ')}`);
  process.exit(1);
}
console.log(`Built dist/server.js (externals imported: ${[...imported].sort().join(', ')})`);
