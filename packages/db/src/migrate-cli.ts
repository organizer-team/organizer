/**
 * `pnpm db:migrate`: MIGRATION_DATABASE_URL (required; never DATABASE_URL), MIGRATIONS_DIR (a path,
 * relative to the working directory; default the repository's `db/migrations`, found from this file:
 * `packages/db/src` or the bundle in `packages/db/dist`), MIGRATION_LOCK_TIMEOUT (each file's
 * `lock_timeout`, default `10s`). Exit 0 when everything is applied, 1 otherwise.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrate } from './migrate.js';

const url = process.env.MIGRATION_DATABASE_URL;
if (!url) {
  console.error('db:migrate: MIGRATION_DATABASE_URL is not set');
  process.exit(1);
}
const dir = process.env.MIGRATIONS_DIR
  ? resolve(process.env.MIGRATIONS_DIR)
  : fileURLToPath(new URL('../../../db/migrations', import.meta.url));
try {
  await migrate({
    connectionString: url,
    dir,
    lockTimeout: process.env.MIGRATION_LOCK_TIMEOUT ?? '10s',
    log: (line) => console.log(`db:migrate: ${line}`),
  });
} catch (err) {
  console.error(`db:migrate: ${(err as Error).message}`);
  process.exit(1);
}
