// Bundles the migration runner into one file, dist/migrate.js (pg included), for the api image:
// `MIGRATION_DATABASE_URL=… MIGRATIONS_DIR=/app/migrations node migrate.js`.
import { build } from 'esbuild';

await build({
  entryPoints: [new URL('../src/migrate-cli.ts', import.meta.url).pathname],
  outfile: new URL('../dist/migrate.js', import.meta.url).pathname,
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  // pg requires pg-native only when asked for it (never here)
  external: ['pg-native'],
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
  logLevel: 'warning',
});
