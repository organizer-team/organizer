import pg from 'pg';

/**
 * Vitest global setup of apps/api and apps/collab (`@organizer/db/test-roles`): creates the
 * cluster-wide roles of db/schema.sql (organizer_app, organizer_auth, organizer_collab) once, before
 * the test files run in parallel. Without it, the first run on a fresh server could fail: several
 * files load the schema at once and race on CREATE ROLE (duplicate key in pg_authid_rolname_index).
 * An advisory lock serialises this setup across the api and collab test processes. Skipped without
 * DB_TEST_ADMIN_URL (the database tests are skipped too).
 */
export default async function setup(): Promise<void> {
  const url = process.env.DB_TEST_ADMIN_URL;
  if (!url) return;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(`select pg_advisory_lock(hashtext('organizer_test_roles'))`);
    await client.query(`do $$
      begin
        if not exists (select from pg_roles where rolname = 'organizer_app') then
          create role organizer_app nologin;
        end if;
        if not exists (select from pg_roles where rolname = 'organizer_auth') then
          create role organizer_auth nologin;
        end if;
        if not exists (select from pg_roles where rolname = 'organizer_collab') then
          create role organizer_collab nologin;
        end if;
      end $$`);
  } finally {
    await client.end(); // also releases the advisory lock
  }
}
