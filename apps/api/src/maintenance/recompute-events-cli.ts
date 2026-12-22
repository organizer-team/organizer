import { createDb } from '@organizer/db';
import { exitCodeOf, formatReport, parseArgs, recomputeEvents } from './recompute-events.js';

/**
 * `pnpm --filter @organizer/api recompute-events [--dry-run]` (docs/deploy/recompute-events.md).
 * Connects with `MAINTENANCE_DATABASE_URL` (a superuser or the table owner; never the API login).
 * Exit 0 when every row could be computed, 1 when some could not or on any error, 2 on bad usage.
 */
async function main(argv: string[]): Promise<number> {
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    console.error(parsed.error);
    return 2;
  }
  const url = process.env.MAINTENANCE_DATABASE_URL;
  if (!url) {
    console.error('MAINTENANCE_DATABASE_URL is not set (a superuser or the table owner).');
    return 2;
  }
  const db = createDb(url, { max: 1, statementTimeoutMillis: 60_000 });
  try {
    const result = await recomputeEvents(db, { dryRun: parsed.dryRun });
    console.log(formatReport(result));
    return exitCodeOf(result);
  } finally {
    await db.destroy();
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(`recompute-events failed: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  },
);
