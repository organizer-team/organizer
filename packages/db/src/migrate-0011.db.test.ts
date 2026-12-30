import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';
import { dbTestAdminUrl } from './test-gate.js';

// Migration 0011 (card columns, 2026-12-29): projects and areas get "column"; the backfill puts card i
// of each space's manual order into column i % 2, positions kept, without a version or revision.
// Applies 0001–0010, inserts fixtures, applies 0011 and checks the data.

const adminUrl = dbTestAdminUrl('packages/db/src/migrate-0011.db.test.ts');
const DB = 'organizer_migrate_0011_test';
const MIGRATIONS = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));

function urlFor(db: string): string {
  const u = new URL(adminUrl!);
  u.pathname = `/${db}`;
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

describe.skipIf(!adminUrl)('migration 0011 (card columns)', () => {
  let dir: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'organizer-0011-'));
    const files = (await readdir(MIGRATIONS)).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    for (const f of files.filter((f) => Number(f.slice(0, 4)) <= 10)) {
      await copyFile(join(MIGRATIONS, f), join(dir, f));
    }
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
      await c.query(`create database ${DB}`);
    });
    await migrate({ connectionString: urlFor(DB), dir });

    await admin(async (c) => {
      const one = async (sql: string, params: unknown[] = []) =>
        (await c.query<{ id: string }>(sql, params)).rows[0]!.id;
      ids.a = await one(
        `insert into users (keycloak_sub, email, idp_name) values ('a', 'a@x.io', 'A') returning id`,
      );
      await c.query(`select set_config('app.user_id', $1, false)`, [ids.a]);
      ids.s1 = await one(`insert into spaces (title, created_by) values ('S1', $1) returning id`, [
        ids.a,
      ]);
      ids.s2 = await one(`insert into spaces (title, created_by) values ('S2', $1) returning id`, [
        ids.a,
      ]);
      const project = (space: string, title: string, position: string) =>
        one(`insert into projects (space_id, title, position) values ($1, $2, $3) returning id`, [
          space,
          title,
          position,
        ]);
      // inserted out of order: the manual order is by position
      ids.p3 = await project(ids.s1, 'P3', 'a3');
      ids.p1 = await project(ids.s1, 'P1', 'a1');
      ids.p2 = await project(ids.s1, 'P2', 'a2');
      ids.pDone = await project(ids.s1, 'Done', 'a0');
      await c.query(
        `update projects set status = 'completed', completed_at = now() where id = $1`,
        [ids.pDone],
      );
      ids.p4 = await project(ids.s1, 'P4', 'a4');
      ids.q1 = await project(ids.s2, 'Q1', 'a5');
      ids.q2 = await project(ids.s2, 'Q2', 'a6');
      const area = (space: string, title: string, position: string) =>
        one(`insert into areas (space_id, title, position) values ($1, $2, $3) returning id`, [
          space,
          title,
          position,
        ]);
      ids.a2 = await area(ids.s1, 'A2', 'a2');
      ids.a1 = await area(ids.s1, 'A1', 'a1');
      ids.a3 = await area(ids.s1, 'A3', 'a3');
      // hidden areas between visible ones: numbered after the visible ones, so these still alternate
      ids.aArch = await area(ids.s1, 'Archived', 'a15');
      ids.aTrash = await area(ids.s1, 'Trashed', 'a25');
      await c.query(`update areas set archived_at = now() where id = $1`, [ids.aArch]);
      await c.query(`update areas set deleted_at = now() where id = $1`, [ids.aTrash]);
    }, DB);

    await copyFile(join(MIGRATIONS, '0011_card_columns.sql'), join(dir, '0011_card_columns.sql'));
    const res = await migrate({ connectionString: urlFor(DB), dir });
    expect(res.applied).toEqual([{ version: 11, name: 'card_columns' }]);
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
    });
  });

  const rowsOf = (table: 'projects' | 'areas') =>
    admin(
      async (c) =>
        (
          await c.query<{ id: string; column: number; position: string; version: number }>(
            `select id, "column", position, version from ${table}`,
          )
        ).rows,
      DB,
    );

  it('puts card i of each space’s manual order into column i % 2, positions kept', async () => {
    const byId = new Map((await rowsOf('projects')).map((r) => [r.id, r]));
    const col = (k: string) => byId.get(ids[k]!)!.column;
    expect([col('p1'), col('p2'), col('p3'), col('p4')]).toEqual([0, 1, 0, 1]);
    // the numbering restarts per space
    expect([col('q1'), col('q2')]).toEqual([0, 1]);
    expect(byId.get(ids.p3!)!.position).toBe('a3');
    const areas = new Map((await rowsOf('areas')).map((r) => [r.id, r]));
    expect([ids.a1, ids.a2, ids.a3].map((id) => areas.get(id!)!.column)).toEqual([0, 1, 0]);
    // the hidden ones follow the visible ones in the numbering (a15, a25: positions 3 and 4)
    expect([ids.aArch, ids.aTrash].map((id) => areas.get(id!)!.column)).toEqual([1, 0]);
  });

  it('makes no version and no revision', async () => {
    const projects = await rowsOf('projects');
    expect(projects.find((r) => r.id === ids.p2)!.version).toBe(1);
    expect(projects.find((r) => r.id === ids.pDone)!.version).toBe(2);
    const n = await admin(
      async (c) =>
        (
          await c.query<{ n: string }>(`select count(*) as n from revisions where entity_id = $1`, [
            ids.p2,
          ])
        ).rows[0]!.n,
      DB,
    );
    expect(Number(n)).toBe(1);
  });
});
