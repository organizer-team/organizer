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

class FakeDriver extends DummyDriver {
  constructor(
    private readonly mode: FakeDbMode,
    private readonly onQuery: OnQuery,
  ) {
    super();
  }

  override async acquireConnection(): Promise<DatabaseConnection> {
    const { mode, onQuery } = this;
    return {
      executeQuery: (query: CompiledQuery): Promise<QueryResult<never>> => {
        onQuery({ sql: query.sql, parameters: query.parameters });
        if (mode === 'failing') return Promise.reject(new Error('connection refused'));
        if (mode === 'hanging') return new Promise(() => {});
        return Promise.resolve({ rows: [] });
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
  }

  override async rollbackTransaction(): Promise<void> {
    this.onQuery({ sql: 'rollback', parameters: [] });
  }
}

/**
 * A Kysely<DB> without a database. Queries return no rows (`ok`), reject
 * (`failing`) or never settle (`hanging`); `onQuery` is called with the compiled
 * SQL and parameters of every query that reaches the connection, and with
 * `begin`, `commit` or `rollback` for transaction steps. `destroy` can be spied on.
 */
export function fakeDb({
  mode = 'ok',
  onQuery = () => {},
}: { mode?: FakeDbMode; onQuery?: OnQuery } = {}): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new FakeDriver(mode, onQuery),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}
