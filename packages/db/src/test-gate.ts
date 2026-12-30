/**
 * Gate of the database integration tests (packages/db, apps/api, apps/collab). Returns `DB_TEST_ADMIN_URL`
 * (a superuser on a scratch server). Without it:
 * - `CI=true`: throws, so the test file fails with a clear message (database tests never skip
 *   silently in CI). `SKIP_DB_TESTS=1` is the explicit opt-out for a CI job that runs them
 *   elsewhere (the `checks` job; the `db` job runs them with a database).
 * - locally: prints a warning and returns undefined; the file's suites skip (`describe.skipIf`).
 */
export function dbTestAdminUrl(file: string): string | undefined {
  const url = process.env.DB_TEST_ADMIN_URL;
  if (url) return url;
  const skipped = `${file}: DB_TEST_ADMIN_URL is not set, so its database tests do not run (see db/README.md)`;
  if (process.env.CI === 'true' && process.env.SKIP_DB_TESTS !== '1') {
    throw new Error(
      `${skipped}. CI=true: set DB_TEST_ADMIN_URL, or SKIP_DB_TESTS=1 in a job that runs them elsewhere.`,
    );
  }
  console.warn(`WARNING: ${skipped}; they are SKIPPED.`);
  return undefined;
}
