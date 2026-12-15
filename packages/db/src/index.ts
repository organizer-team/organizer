import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './types.js';

export type * from './types.js';

/** PostgreSQL `date` (OID 1082) and `timestamp` without time zone (OID 1114). */
const DATE_OID = 1082;
const TIMESTAMP_OID = 1114;

/**
 * pg's type parsers, except `date` and `timestamp` (without zone): kept as the text PostgreSQL sends
 * (`YYYY-MM-DD`, `YYYY-MM-DD HH:MM:SS`; the generated types say `string`: kysely-codegen
 * `dateParser: "string"` and overrides for `events.start_local` / `end_local`), never a `Date` read in
 * the server's local zone (a wall-clock time has no zone, para-model f.2). Per pool, not global.
 */
const getTypeParser = ((oid: number, format?: 'text' | 'binary') =>
  (oid === DATE_OID || oid === TIMESTAMP_OID) && format !== 'binary'
    ? (value: string) => value
    : pg.types.getTypeParser(oid, format ?? 'text')) as typeof pg.types.getTypeParser;

/**
 * Creates a Kysely instance with its own connection pool. The caller owns it and
 * must call `destroy()` when done. Every request must run in a transaction as
 * `organizer_app` with `app.user_id` set, so Row Level Security applies.
 *
 * Options:
 * - `statementTimeoutMillis` (default 10000): the PostgreSQL `statement_timeout`
 *   of every connection in the pool, so it applies to every query (user
 *   resolution, request transactions, readiness). A statement that runs longer
 *   fails with SQLSTATE 57014 (query_canceled).
 * - `max`: the pool size (pg's default 10).
 *
 * `date` columns (e.g. `projects.deadline`) are returned as `YYYY-MM-DD` strings, `timestamp` columns
 * (without zone: `events.start_local`, `end_local`) as `YYYY-MM-DD HH:MM:SS` strings.
 */
export function createDb(
  connectionString: string,
  options: {
    onPoolError?: (err: Error) => void;
    /** How long to wait for a new connection before failing; pg's default 0 waits forever. */
    connectionTimeoutMillis?: number;
    /** `statement_timeout` for every connection, in ms (default 10000). */
    statementTimeoutMillis?: number;
    /** Maximum number of pooled connections (pg's default 10). */
    max?: number;
  } = {},
): Kysely<DB> {
  const pool = new pg.Pool({
    connectionString,
    types: { getTypeParser },
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? 5000,
    statement_timeout: options.statementTimeoutMillis ?? 10000,
    ...(options.max === undefined ? {} : { max: options.max }),
  });
  // An idle client that loses its connection (e.g. the server restarts) makes the
  // pool emit 'error'; unhandled, that crashes the process. The pool drops the
  // client, the next query fails (and /health/ready reports 503) or reconnects.
  pool.on('error', (err) => options.onPoolError?.(err));
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
