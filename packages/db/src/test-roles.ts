import { readFile } from 'node:fs/promises';
import pg from 'pg';

const ROLES_MARKER = '-- ---------------------------------------------------------------- roles';
const SECTION_MARKER = '-- ----------------------------------------------------------------';

/**
 * The role-creation section of db/schema.sql (from its `roles` marker to the next section marker),
 * so the test setup runs exactly the schema's statements instead of a copy of them.
 */
export function rolesSection(schema: string): string {
  const start = schema.indexOf(ROLES_MARKER);
  if (start < 0) throw new Error('db/schema.sql: the roles section marker is missing');
  const from = start + ROLES_MARKER.length;
  const end = schema.indexOf(SECTION_MARKER, from);
  const section = schema.slice(from, end < 0 ? undefined : end);
  if (!/create role/i.test(section)) {
    throw new Error('db/schema.sql: the roles section creates no role');
  }
  return section;
}

/**
 * Vitest global setup of packages/db, apps/api and apps/collab (`@organizer/db/test-roles`): creates the
 * cluster-wide roles of db/schema.sql (organizer_app, organizer_auth, organizer_collab) once, before
 * the test files run in parallel, by running the schema's own roles section. Without it, the first
 * run on a fresh server could fail: several files load the schema at once and race on CREATE ROLE
 * (duplicate key in pg_authid_rolname_index). An advisory lock serialises this setup across the api
 * and collab test processes. Skipped without DB_TEST_ADMIN_URL (the database tests are skipped too).
 */
export default async function setup(): Promise<void> {
  const url = process.env.DB_TEST_ADMIN_URL;
  if (!url) return;
  const schema = await readFile(new URL('../../../db/schema.sql', import.meta.url), 'utf8');
  const sql = rolesSection(schema);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`select pg_advisory_lock(hashtext('organizer_test_roles'))`);
    await client.query(sql);
  } finally {
    await client.end(); // also releases the advisory lock
  }
}
