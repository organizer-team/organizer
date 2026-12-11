import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { fakeDb, type RecordedQuery } from '../test-utils/fake-db.js';
import { withUserTx } from './with-user-tx.js';

const USER = '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d';

describe('withUserTx', () => {
  it('begin -> role organizer_app -> app.user_id -> fn -> commit', async () => {
    const log: RecordedQuery[] = [];
    const db = fakeDb({ onQuery: (q) => log.push(q) });
    const result = await withUserTx(db, USER, async (trx) => {
      await sql`select 42`.execute(trx);
      return 'done';
    });
    expect(result).toBe('done');
    expect(log).toEqual([
      { sql: 'begin', parameters: [] },
      { sql: 'set local role organizer_app', parameters: [] },
      { sql: "select set_config('app.user_id', $1, true)", parameters: [USER] },
      { sql: 'select 42', parameters: [] },
      { sql: 'commit', parameters: [] },
    ]);
    await db.destroy();
  });

  it('a throwing fn rolls back and rethrows', async () => {
    const log: string[] = [];
    const db = fakeDb({ onQuery: (q) => log.push(q.sql) });
    const boom = new Error('boom');
    await expect(
      withUserTx(db, USER, async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(log).toEqual([
      'begin',
      'set local role organizer_app',
      "select set_config('app.user_id', $1, true)",
      'rollback',
    ]);
    await db.destroy();
  });
});
