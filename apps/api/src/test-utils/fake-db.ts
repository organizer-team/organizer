import type { DB } from '@organizer/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';

export type FakeDbMode = 'ok' | 'failing' | 'hanging';

/** What reaches the connection: a query's SQL and parameters, or a transaction step. */
export interface RecordedQuery {
  sql: string;
  parameters: readonly unknown[];
}

type OnQuery = (query: RecordedQuery) => void;
/** Rows a query returns in `ok` mode (default: none). */
type Respond = (query: RecordedQuery) => unknown[];

class FakeDriver extends DummyDriver {
  constructor(
    private readonly mode: FakeDbMode,
    private readonly onQuery: OnQuery,
    private readonly respond: Respond,
    private readonly commitError?: unknown,
  ) {
    super();
  }

  override async acquireConnection(): Promise<DatabaseConnection> {
    const { mode, onQuery, respond } = this;
    return {
      executeQuery: (query: CompiledQuery): Promise<QueryResult<never>> => {
        const recorded = { sql: query.sql, parameters: query.parameters };
        onQuery(recorded);
        if (mode === 'failing') return Promise.reject(new Error('connection refused'));
        if (mode === 'hanging') return new Promise(() => {});
        return Promise.resolve({ rows: respond(recorded) as never[] });
      },
      // eslint-disable-next-line require-yield
      streamQuery: async function* () {
        throw new Error('not supported');
      },
    };
  }

  override async beginTransaction(): Promise<void> {
    this.onQuery({ sql: 'begin', parameters: [] });
  }

  override async commitTransaction(): Promise<void> {
    this.onQuery({ sql: 'commit', parameters: [] });
    if (this.commitError !== undefined) throw this.commitError;
  }

  override async rollbackTransaction(): Promise<void> {
    this.onQuery({ sql: 'rollback', parameters: [] });
  }
}

/**
 * A Kysely<DB> without a database. Queries return `respond`'s rows, by default none (`ok`), reject
 * (`failing`) or never settle (`hanging`); `onQuery` is called with the compiled
 * SQL and parameters of every query that reaches the connection, and with
 * `begin`, `commit` or `rollback` for transaction steps. `commitError`, if set, is thrown
 * by COMMIT (like a deferred constraint). `destroy` can be spied on.
 */
export function fakeDb({
  mode = 'ok',
  onQuery = () => {},
  respond = () => [],
  commitError,
}: {
  mode?: FakeDbMode;
  onQuery?: OnQuery;
  respond?: Respond;
  commitError?: unknown;
} = {}): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new FakeDriver(mode, onQuery, respond, commitError),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}
