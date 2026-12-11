import type { DB } from '@organizer/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type DatabaseConnection,
  type QueryResult,
} from 'kysely';

export type FakeDbMode = 'ok' | 'failing' | 'hanging';

class FakeDriver extends DummyDriver {
  constructor(
    private readonly mode: FakeDbMode,
    private readonly onQuery: () => void,
  ) {
    super();
  }

  override async acquireConnection(): Promise<DatabaseConnection> {
    const { mode, onQuery } = this;
    return {
      executeQuery: (): Promise<QueryResult<never>> => {
        onQuery();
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
}

/**
 * A Kysely<DB> without a database. Queries return no rows (`ok`), reject
 * (`failing`) or never settle (`hanging`); `onQuery` is called for every query
 * that reaches the connection. `destroy` can be spied on.
 */
export function fakeDb({
  mode = 'ok',
  onQuery = () => {},
}: { mode?: FakeDbMode; onQuery?: () => void } = {}): Kysely<DB> {
  return new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => new FakeDriver(mode, onQuery),
      createIntrospector: (db) => new PostgresIntrospector(db),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
}
