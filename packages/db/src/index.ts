import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './types.js';

export type * from './types.js';

/**
 * Creates a Kysely instance with its own connection pool. The caller owns it and
 * must call `destroy()` when done. Every request must run in a transaction as
 * `organizer_app` with `app.user_id` set, so Row Level Security applies.
 */
export function createDb(
  connectionString: string,
  options: {
    onPoolError?: (err: Error) => void;
    /** How long to wait for a new connection before failing; pg's default 0 waits forever. */
    connectionTimeoutMillis?: number;
  } = {},
): Kysely<DB> {
  const pool = new pg.Pool({
    connectionString,
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5000,
  });
  // An idle client that loses its connection (e.g. the server restarts) makes the
  // pool emit 'error'; unhandled, that crashes the process. The pool drops the
  // client, the next query fails (and /health/ready reports 503) or reconnects.
  pool.on('error', (err) => options.onPoolError?.(err));
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
