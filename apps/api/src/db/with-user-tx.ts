import type { DB } from '@organizer/db';
import { sql, type Kysely, type Transaction } from 'kysely';

/**
 * Runs `fn` in one transaction as `organizer_app` with `app.user_id` set, so Row
 * Level Security applies. Both settings are transaction-local and end with it.
 * Commits when `fn` resolves, rolls back and rethrows when it throws. Handlers
 * touch user data only through `trx`.
 */
export function withUserTx<T>(
  db: Kysely<DB>,
  userId: string,
  fn: (trx: Transaction<DB>) => Promise<T>,
): Promise<T> {
  return db.transaction().execute(async (trx) => {
    await sql`set local role organizer_app`.execute(trx);
    await sql`select set_config('app.user_id', ${userId}, true)`.execute(trx);
    return fn(trx);
  });
}
