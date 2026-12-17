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
      expect((err as UserForbiddenError).code).toBe('missing_email');
    }
    expect(log).toEqual([]);
    await db.destroy();
  });

  it('runs as organizer_auth: select, account_deleted on a miss, upsert, then select by sub', async () => {
    const log: RecordedQuery[] = [];
    const db = fakeDb({ onQuery: (q) => log.push(q) });
    // The fake returns no rows: not deleted, the upsert and the select find nothing (gone
    // meanwhile), so the call answers account_deleted.
    const err = await resolveUser(db, {
      sub: 'sub-1',
      email: 'ann@example.com',
      username: 'ann',
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserForbiddenError);
    expect((err as UserForbiddenError).code).toBe('account_deleted');
    const sqls = log.map((q) => q.sql.replace(/\s+/g, ' ').trim());
    expect(sqls[0]).toBe('begin');
    expect(sqls[1]).toBe('set local role organizer_auth');
    expect(sqls[2]).toBe(
      'select id, email::text as email, idp_name, email_verified, avatar_url from users where keycloak_sub = $1',
    );
    expect(log[2]!.parameters).toEqual(['sub-1']);
    expect(sqls[3]).toBe('select account_deleted($1) as deleted');
    expect(log[3]!.parameters).toEqual(['sub-1']);
    expect(sqls[4]).toMatch(/^insert into users .* on conflict \(keycloak_sub\) do update/);
    expect(log[4]!.parameters).toEqual(['sub-1', 'ann@example.com', 'ann', false, null]);
    expect(sqls[5]).toBe('select "id" from "users" where "keycloak_sub" = $1');
    expect(log[5]!.parameters).toEqual(['sub-1']);
    await db.destroy();
  });

  it('the sub of a deleted account -> UserForbiddenError account_deleted, nothing inserted', async () => {
    const log: RecordedQuery[] = [];
    const db = fakeDb({
      onQuery: (q) => log.push(q),
      respond: (q) => (/account_deleted/.test(q.sql) ? [{ deleted: true }] : []),
    });
    const err = await resolveUser(db, { sub: 'gone', email: 'a@b.c' }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UserForbiddenError);
    expect((err as UserForbiddenError).code).toBe('account_deleted');
    expect(log.some((q) => /insert/.test(q.sql))).toBe(false);
    await db.destroy();
  });

  it('the users trigger refusing a deleted sub (42501 account_deleted) -> account_deleted', async () => {
    const db = fakeDb({
      respond: (q) => {
        if (/^\s*insert/.test(q.sql))
          throw Object.assign(new Error('account_deleted'), {
            code: '42501',
            constraint: 'account_deleted',
          });
        return [];
      },
    });
    const err = await resolveUser(db, { sub: 'race', email: 'a@b.c' }).catch((e: unknown) => e);
    expect((err as UserForbiddenError).code).toBe('account_deleted');
    await db.destroy();
  });

  it('a known user whose email_verified alone changed takes the upsert path with the new value', async () => {
    const log: RecordedQuery[] = [];
    const known = {
      id: 'u-1',
      email: 'ann@example.com',
      idp_name: 'ann',
      email_verified: false,
      avatar_url: null,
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
    expect(log[3]!.parameters).toEqual(['sub-1', 'ann@example.com', 'ann', true, null]);
    expect(sqls[4]).toBe('commit');
    await db.destroy();
  });

  it('a known user with unchanged claims (email_verified included) is only read', async () => {
    const log: RecordedQuery[] = [];
    const known = {
      id: 'u-1',
      email: 'ann@example.com',
      idp_name: 'ann',
      email_verified: true,
      avatar_url: null,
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

  describe('avatar (the picture claim, already checked by @organizer/auth)', () => {
    const known = {
      id: 'u-1',
      email: 'ann@example.com',
      idp_name: 'ann',
      email_verified: false,
      avatar_url: 'https://img.example/old.png',
    };
    async function run(picture: string | undefined) {
      const log: RecordedQuery[] = [];
      const db = fakeDb({ onQuery: (q) => log.push(q), respond: () => [known] });
      await resolveUser(db, {
        sub: 'sub-1',
        email: 'ann@example.com',
        username: 'ann',
        ...(picture === undefined ? {} : { picture }),
      });
      await db.destroy();
      return log.find((q) => /^\s*insert/.test(q.sql));
    }

    it('an unchanged picture is only read', async () => {
      expect(await run('https://img.example/old.png')).toBeUndefined();
    });

    it('a new picture is written (upsert with avatar_url)', async () => {
      const ins = await run('https://img.example/new.png');
      expect(ins?.sql).toMatch(/avatar_url = excluded\.avatar_url/);
      expect(ins?.parameters).toEqual([
        'sub-1',
        'ann@example.com',
        'ann',
        false,
        'https://img.example/new.png',
      ]);
    });

    it('a missing (or invalid, dropped by toAuthUser) picture clears the stored one', async () => {
      const ins = await run(undefined);
      expect(ins?.parameters).toEqual(['sub-1', 'ann@example.com', 'ann', false, null]);
    });

    it('a picture the database CHECK refuses is retried without the avatar (sign-in still works)', async () => {
      const log: RecordedQuery[] = [];
      let refused = false;
      const db = fakeDb({
        onQuery: (q) => log.push(q),
        respond: (q) => {
          if (/^\s*insert/.test(q.sql) && q.parameters[4] !== null) {
            refused = true;
            throw Object.assign(new Error('check'), {
              code: '23514',
              constraint: 'users_avatar_url_check',
            });
          }
          return /^\s*insert/.test(q.sql) ? [{ id: 'u-9' }] : [];
        },
      });
      const user = await resolveUser(db, {
        sub: 'sub-9',
        email: 'z@example.com',
        username: 'z',
        picture: 'https://img.example/drift.png',
      });
      expect(refused).toBe(true);
      expect(user).toEqual({ id: 'u-9', sub: 'sub-9' });
      const inserts = log.filter((q) => /^\s*insert/.test(q.sql));
      expect(inserts.map((q) => q.parameters[4])).toEqual(['https://img.example/drift.png', null]);
      await db.destroy();
    });
  });
});
