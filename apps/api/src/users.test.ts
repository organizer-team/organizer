import { NoResultError } from 'kysely';
import { describe, expect, it } from 'vitest';
import { UserForbiddenError } from './plugins/auth.js';
import { fakeDb, type RecordedQuery } from './test-utils/fake-db.js';
import { displayNameOf, resolveUser } from './users.js';

describe('displayNameOf', () => {
  it('prefers name, then preferred_username, then the email local part', () => {
    expect(displayNameOf({ sub: 's', name: ' Ann ', username: 'ann', email: 'a@b.c' })).toBe('Ann');
    expect(displayNameOf({ sub: 's', name: '  ', username: ' ann ', email: 'a@b.c' })).toBe('ann');
    expect(displayNameOf({ sub: 's', name: '', username: '', email: 'bob@b.c' })).toBe('bob');
    expect(displayNameOf({ sub: 's', email: ' bob@b.c' })).toBe('bob');
  });

  it('is undefined when nothing is usable', () => {
    expect(displayNameOf({ sub: 's' })).toBeUndefined();
    expect(displayNameOf({ sub: 's', email: '@b.c' })).toBeUndefined();
  });

  it('cuts to 80 characters (code points)', () => {
    expect(displayNameOf({ sub: 's', name: 'x'.repeat(200) })).toBe('x'.repeat(80));
    const emoji = '\u{1F600}'.repeat(81);
    expect([...displayNameOf({ sub: 's', name: emoji })!]).toHaveLength(80);
  });
});

describe('resolveUser (no database)', () => {
  it('missing or blank email -> UserForbiddenError, no query', async () => {
    const log: RecordedQuery[] = [];
    const db = fakeDb({ onQuery: (q) => log.push(q) });
    for (const email of [undefined, '  ']) {
      const err = await resolveUser(db, { sub: 's', name: 'Ann', email }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UserForbiddenError);
      expect((err as UserForbiddenError).reason).toBe('missing_email_claim');
    }
    expect(log).toEqual([]);
    await db.destroy();
  });

  it('runs as organizer_auth: select, upsert, then select by sub when nothing was returned', async () => {
    const log: RecordedQuery[] = [];
    const db = fakeDb({ onQuery: (q) => log.push(q) });
    // The fake returns no rows, so the select finds nothing and the call rejects.
    await expect(
      resolveUser(db, { sub: 'sub-1', email: 'ann@example.com', username: 'ann' }),
    ).rejects.toBeInstanceOf(NoResultError);
    const sqls = log.map((q) => q.sql.replace(/\s+/g, ' ').trim());
    expect(sqls[0]).toBe('begin');
    expect(sqls[1]).toBe('set local role organizer_auth');
    expect(sqls[2]).toBe(
      'select id, email::text as email, display_name, email_verified from users where keycloak_sub = $1',
    );
    expect(log[2]!.parameters).toEqual(['sub-1']);
    expect(sqls[3]).toMatch(/^insert into users .* on conflict \(keycloak_sub\) do update/);
    expect(log[3]!.parameters).toEqual(['sub-1', 'ann@example.com', 'ann', false]);
    expect(sqls[4]).toBe('select "id" from "users" where "keycloak_sub" = $1');
    expect(log[4]!.parameters).toEqual(['sub-1']);
    expect(sqls[5]).toBe('rollback');
    await db.destroy();
  });

  it('a known user whose email_verified alone changed takes the upsert path with the new value', async () => {
    const log: RecordedQuery[] = [];
    const known = {
      id: 'u-1',
      email: 'ann@example.com',
      display_name: 'ann',
      email_verified: false,
    };
    const db = fakeDb({
      onQuery: (q) => log.push(q),
      respond: (q) =>
        /^\s*select id, email/.test(q.sql) || /^insert/.test(q.sql.trim()) ? [known] : [],
    });
    const user = await resolveUser(db, {
      sub: 'sub-1',
      email: 'ann@example.com',
      username: 'ann',
      emailVerified: true,
    });
    expect(user).toEqual({ id: 'u-1', sub: 'sub-1' });
    const sqls = log.map((q) => q.sql.replace(/\s+/g, ' ').trim());
    expect(sqls[3]).toMatch(/^insert into users .* on conflict \(keycloak_sub\) do update/);
    expect(log[3]!.parameters).toEqual(['sub-1', 'ann@example.com', 'ann', true]);
    expect(sqls[4]).toBe('commit');
    await db.destroy();
  });

  it('a known user with unchanged claims (email_verified included) is only read', async () => {
    const log: RecordedQuery[] = [];
    const known = {
      id: 'u-1',
      email: 'ann@example.com',
      display_name: 'ann',
      email_verified: true,
    };
    const db = fakeDb({ onQuery: (q) => log.push(q), respond: () => [known] });
    await resolveUser(db, {
      sub: 'sub-1',
      email: 'ann@example.com',
      username: 'ann',
      emailVerified: true,
    });
    expect(log).toHaveLength(4); // begin, set role, select, commit
    expect(log.some((q) => /insert/.test(q.sql))).toBe(false);
    await db.destroy();
  });
});
