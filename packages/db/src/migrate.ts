/**
 * Migration runner (`pnpm db:migrate`; no migration library). Applies the pending
 * `NNNN_name.sql` files of a directory in numeric order, each in its own transaction together with
 * its `schema_migrations` row, under a session advisory lock (one runner at a time). Refuses, before
 * applying anything, when an applied file's checksum changed or an applied version's file is missing.
 * Never connects through DATABASE_URL; the CLI (`migrate-cli.ts`) reads MIGRATION_DATABASE_URL.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

/** The fixed key of the runner's `pg_advisory_lock` (any other user of advisory locks must avoid it). */
export const MIGRATION_LOCK_KEY = 7_302_026_001;

/** Roles whose members (with SET) must never run migrations: the application roles. */
export const APP_ROLES = ['organizer_app', 'organizer_auth', 'organizer_collab'] as const;

const FILE_RE = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export interface MigrationFile {
  version: number;
  name: string;
  file: string;
  checksum: string;
  sql: string;
}

export class MigrationError extends Error {
  override name = 'MigrationError';
}

export interface MigrateOptions {
  connectionString: string;
  dir: string;
  /** `lock_timeout` of each file's transaction (a PostgreSQL interval string); default '10s'. */
  lockTimeout?: string;
  log?: (line: string) => void;
}

export interface MigrateResult {
  applied: { version: number; name: string }[];
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** The migration files of `dir`, by version; any other `.sql` name or a duplicate version is an error. */
export async function readMigrations(dir: string): Promise<MigrationFile[]> {
  const files: MigrationFile[] = [];
  for (const file of (await readdir(dir)).sort()) {
    if (!file.endsWith('.sql')) continue;
    const m = FILE_RE.exec(file);
    if (!m)
      throw new MigrationError(`${file}: a migration file is named NNNN_name.sql (lower case)`);
    const version = Number(m[1]);
    if (version < 1) throw new MigrationError(`${file}: versions start at 0001`);
    if (files.some((f) => f.version === version)) {
      throw new MigrationError(`${file}: version ${m[1]} is used twice`);
    }
    const sql = await readFile(join(dir, file), 'utf8');
    files.push({ version, name: m[2]!, file, checksum: sha256(sql), sql });
  }
  return files.sort((a, b) => a.version - b.version);
}

export async function migrate(opts: MigrateOptions): Promise<MigrateResult> {
  const log = opts.log ?? (() => {});
  const files = await readMigrations(opts.dir);
  const client = new pg.Client({
    connectionString: opts.connectionString,
    application_name: 'organizer-migrate',
  });
  await client.connect();
  try {
    await refuseAppRoles(client);
    log(`waiting for the migration lock ${MIGRATION_LOCK_KEY}`);
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await client.query(`create table if not exists schema_migrations (
        version    int primary key,
        name       text not null,
        checksum   text not null,
        applied_at timestamptz not null default now()
      )`);
      const { rows } = await client.query<{ version: number; name: string; checksum: string }>(
        'select version, name, checksum from schema_migrations order by version',
      );
      const byVersion = new Map(files.map((f) => [f.version, f]));
      const problems: string[] = [];
      for (const row of rows) {
        const f = byVersion.get(row.version);
        if (!f) problems.push(`applied migration ${row.version} (${row.name}) has no file`);
        else if (f.checksum !== row.checksum) {
          problems.push(
            `${f.file} changed after it was applied (checksum differs); add a new migration`,
          );
        }
      }
      if (problems.length > 0) throw new MigrationError(problems.join('; '));

      const done = new Set(rows.map((r) => r.version));
      const applied: MigrateResult['applied'] = [];
      for (const f of files) {
        if (done.has(f.version)) continue;
        log(`applying ${f.file}`);
        await client.query('begin');
        try {
          await client.query("select set_config('lock_timeout', $1, true)", [
            opts.lockTimeout ?? '10s',
          ]);
          await client.query(f.sql);
          await client.query(
            'insert into schema_migrations (version, name, checksum) values ($1, $2, $3)',
            [f.version, f.name, f.checksum],
          );
          await client.query('commit');
        } catch (err) {
          await client.query('rollback').catch(() => {});
          throw new MigrationError(
            `${f.file} failed and was rolled back: ${(err as Error).message}`,
          );
        }
        applied.push({ version: f.version, name: f.name });
      }
      log(applied.length === 0 ? 'nothing to apply' : `applied ${applied.length} migration(s)`);
      return { applied };
    } finally {
      await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    }
  } finally {
    await client.end();
  }
}

async function refuseAppRoles(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ rolname: string }>(
    `select r.rolname
       from pg_roles r, pg_roles me
      where me.rolname = current_user and not me.rolsuper
        and r.rolname = any($1::text[]) and pg_has_role(current_user, r.oid, 'SET')`,
    [APP_ROLES],
  );
  if (rows.length > 0) {
    throw new MigrationError(
      `refusing to migrate as a member of ${rows.map((r) => r.rolname).join(', ')}; use the schema owner (organizer_owner)`,
    );
  }
}
