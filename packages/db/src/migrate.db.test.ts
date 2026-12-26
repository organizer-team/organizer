import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MIGRATION_LOCK_KEY, MigrationError, migrate, readMigrations } from './migrate.js';
import { dbTestAdminUrl } from './test-gate.js';

const adminUrl = dbTestAdminUrl('packages/db/src/migrate.db.test.ts');
const DB = 'organizer_migrate_test';

function urlFor(db: string, user?: string, password?: string): string {
  const u = new URL(adminUrl!);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user;
    u.password = password ?? '';
  }
  return u.toString();
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>, db = 'postgres'): Promise<T> {
  const c = new pg.Client({ connectionString: urlFor(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

describe.skipIf(!adminUrl)('migration runner', () => {
  let dir: string;
  const url = () => urlFor(DB);
  const write = (file: string, sql: string) => writeFile(join(dir, file), sql);
  const rows = () =>
    admin(
      async (c) =>
        (await c.query('select version, name, checksum from schema_migrations order by version'))
          .rows,
      DB,
    );
  const tables = () =>
    admin(
      async (c) =>
        (
          await c.query<{ t: string }>(
            "select tablename as t from pg_tables where schemaname = 'public' order by 1",
          )
        ).rows.map((r) => r.t),
      DB,
    );

  beforeAll(async () => {
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
    });
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'organizer-migrate-'));
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
      await c.query(`create database ${DB}`);
    });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  afterAll(async () => {
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
      await c.query('drop role if exists organizer_migrate_test_app');
    });
  });

  it('applies the pending files in numeric order and records them', async () => {
    await write('0002_b.sql', 'create table b (id int references a (id));');
    await write('0001_a.sql', 'create table a (id int primary key);');
    await write('README.md', 'not a migration');
    const res = await migrate({ connectionString: url(), dir });
    expect(res.applied).toEqual([
      { version: 1, name: 'a' },
      { version: 2, name: 'b' },
    ]);
    const files = await readMigrations(dir);
    expect(await rows()).toEqual(
      files.map((f) => ({ version: f.version, name: f.name, checksum: f.checksum })),
    );
    expect(await tables()).toEqual(['a', 'b', 'schema_migrations']);
  });

  it('a rerun applies nothing; a new file is applied alone', async () => {
    await write('0001_a.sql', 'create table a (id int primary key);');
    await migrate({ connectionString: url(), dir });
    expect((await migrate({ connectionString: url(), dir })).applied).toEqual([]);
    await write('0002_b.sql', 'create table b (id int);');
    expect((await migrate({ connectionString: url(), dir })).applied).toEqual([
      { version: 2, name: 'b' },
    ]);
    expect((await rows()).map((r) => r.version)).toEqual([1, 2]);
  });

  it('refuses, applying nothing, when an applied file changed or is missing', async () => {
    await write('0001_a.sql', 'create table a (id int primary key);');
    await migrate({ connectionString: url(), dir });
    await write('0001_a.sql', 'create table a (id int primary key); -- edited');
    await write('0002_b.sql', 'create table b (id int);');
    await expect(migrate({ connectionString: url(), dir })).rejects.toThrow(/0001_a\.sql changed/);
    expect(await tables()).toEqual(['a', 'schema_migrations']);

    await rm(join(dir, '0001_a.sql'));
    await expect(migrate({ connectionString: url(), dir })).rejects.toThrow(
      /applied migration 1 \(a\) has no file/,
    );
    expect(await tables()).toEqual(['a', 'schema_migrations']);
  });

  it('a failing file is rolled back whole (no row, no partial objects); earlier files stay', async () => {
    await write('0001_a.sql', 'create table a (id int primary key);');
    await write('0002_bad.sql', 'create table partial (id int);\nselect 1/0;');
    await write('0003_c.sql', 'create table c (id int);');
    const err = await migrate({ connectionString: url(), dir }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MigrationError);
    expect((err as Error).message).toMatch(/0002_bad\.sql failed and was rolled back/);
    expect((await rows()).map((r) => r.version)).toEqual([1]);
    expect(await tables()).toEqual(['a', 'schema_migrations']);
  });

  it('waits for the advisory lock held by another session', async () => {
    await write('0001_a.sql', 'create table a (id int primary key);');
    const holder = new pg.Client({ connectionString: url() });
    await holder.connect();
    try {
      await holder.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
      let settled = false;
      const run = migrate({ connectionString: url(), dir }).finally(() => {
        settled = true;
      });
      await new Promise((r) => setTimeout(r, 500));
      expect(settled).toBe(false);
      expect(await tables()).toEqual([]);
      await holder.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]);
      expect((await run).applied).toEqual([{ version: 1, name: 'a' }]);
    } finally {
      await holder.end();
    }
  });

  it('a file waiting longer than lockTimeout for a lock fails and is rolled back', async () => {
    await write('0001_a.sql', 'create table a (id int primary key);');
    await migrate({ connectionString: url(), dir });
    await write('0002_b.sql', 'create table b (id int);\nalter table a add column x int;');
    const holder = new pg.Client({ connectionString: url() });
    await holder.connect();
    try {
      await holder.query('begin');
      await holder.query('lock table a in access share mode');
      const started = Date.now();
      await expect(migrate({ connectionString: url(), dir, lockTimeout: '300ms' })).rejects.toThrow(
        /0002_b\.sql failed and was rolled back: .*lock timeout/,
      );
      expect(Date.now() - started).toBeLessThan(5000);
      await holder.query('rollback');
    } finally {
      await holder.end();
    }
    expect((await rows()).map((r) => r.version)).toEqual([1]);
    expect(await tables()).toEqual(['a', 'schema_migrations']);
  });

  it('refuses to run as a member of an application role', async () => {
    await admin(async (c) => {
      await c.query('drop role if exists organizer_migrate_test_app');
      await c.query("create role organizer_migrate_test_app login password 'x'");
      await c.query(
        "do $$ begin if not exists (select from pg_roles where rolname = 'organizer_app') then create role organizer_app nologin; end if; end $$",
      );
      await c.query('grant organizer_app to organizer_migrate_test_app with inherit false');
      await c.query(`grant all on database ${DB} to organizer_migrate_test_app`);
    });
    await write('0001_a.sql', 'create table a (id int primary key);');
    await expect(
      migrate({ connectionString: urlFor(DB, 'organizer_migrate_test_app', 'x'), dir }),
    ).rejects.toThrow(/refusing to migrate as a member of organizer_app/);
    expect(await tables()).toEqual([]);
  });

  it('rejects a file name that is not NNNN_name.sql', async () => {
    await write('1_a.sql', 'select 1;');
    await expect(migrate({ connectionString: url(), dir })).rejects.toThrow(/NNNN_name\.sql/);
  });
});
