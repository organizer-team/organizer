import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './types.js';

export type * from './types.js';

/**
 * Creates a Kysely instance with its own connection pool. The caller owns it and
 * must call `destroy()` when done. Every request must run in a transaction as
 * `organizer_app` with `app.user_id` set, so Row Level Security applies.
 */
export function createDb(connectionString: string): Kysely<DB> {
  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool: new pg.Pool({ connectionString }) }),
  });
}
