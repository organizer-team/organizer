import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './migrate.js';
import { dbTestAdminUrl } from './test-gate.js';

// Migration 0008 (capture-classify.md 14 PR 5): tasks and events leave Resources for their kind's
// home, folder links to them go, and every move is a system revision. Applies 0001–0007, inserts
// fixtures in the old shape, applies 0008 and checks the data.

const adminUrl = dbTestAdminUrl('packages/db/src/migrate-0008.db.test.ts');
const DB = 'organizer_migrate_0008_test';
const MIGRATIONS = fileURLToPath(new URL('../../../db/migrations/', import.meta.url));

function urlFor(db: string): string {
  const u = new URL(adminUrl!);
  u.pathname = `/${db}`;
  return u.toString();
}

async function admin<T>(fn: (c: pg.Client) => Promise<T>, db = 'postgres'): Promise<T> {
  const c = new pg.Client({ connectionString: urlFor(db) });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

type Ids = Record<string, string>;

describe.skipIf(!adminUrl)('migration 0008 (homes per kind)', () => {
  let dir: string;
  const ids: Ids = {};
  let before: { id: string; versions: number; revisions: number }[] = [];
  let logBefore = 0;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'organizer-0008-'));
    const files = (await readdir(MIGRATIONS)).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    for (const f of files.filter((f) => Number(f.slice(0, 4)) <= 7)) {
      await copyFile(join(MIGRATIONS, f), join(dir, f));
    }
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
      await c.query(`create database ${DB}`);
    });
    await migrate({ connectionString: urlFor(DB), dir });

    await admin(async (c) => {
      const one = async (sql: string, params: unknown[] = []) =>
        (await c.query<{ id: string }>(sql, params)).rows[0]!.id;
      const as = (user: string | null) =>
        c.query(`select set_config('app.user_id', $1, false)`, [user ?? '']);
      ids.a = await one(
        `insert into users (keycloak_sub, email, idp_name) values ('a', 'a@x.io', 'A') returning id`,
      );
      ids.b = await one(
        `insert into users (keycloak_sub, email, idp_name) values ('b', 'b@x.io', 'B') returning id`,
      );
      ids.sp = await one(
        `insert into spaces (title, created_by) values ('Team', $1) returning id`,
        [ids.a],
      );
      await c.query(
        `insert into space_members (space_id, user_id, role) values ($1, $2, 'editor')`,
        [ids.sp, ids.b],
      );

      await as(ids.a);
      const folder = (title: string, parent: string | null = null) =>
        one(`insert into folders (space_id, parent_id, title) values ($1, $2, $3) returning id`, [
          ids.sp,
          parent,
          title,
        ]);
      ids.f = await folder('F');
      ids.trTop = await folder('Trashed top');
      ids.trSub = await folder('Trashed sub', ids.trTop);
      ids.arTop = await folder('Archived top');
      ids.arSub = await folder('Archived sub', ids.arTop);
      const task = (title: string, home: string, folderId: string | null) =>
        one(
          `insert into tasks (space_id, home, folder_id, title) values ($1, $2, $3, $4) returning id`,
          [ids.sp, home, folderId, title],
        );
      const event = (title: string, home: string, folderId: string | null) =>
        one(
          `insert into events (space_id, home, folder_id, title, start_at, end_at, start_local, end_local)
           values ($1, $2, $3, $4, now(), now() + interval '1 hour', localtimestamp, localtimestamp)
           returning id`,
          [ids.sp, home, folderId, title],
        );
      ids.tRoot = await task('Root task', 'resources', null);
      ids.eRoot = await event('Root event', 'resources', null);
      ids.tF = await task('Task in F', 'resources', ids.f);
      ids.eF = await event('Event in F', 'resources', ids.f);
      ids.tTr = await task('Task trashed chain', 'resources', ids.trSub);
      ids.eTr = await event('Event trashed chain', 'resources', ids.trSub);
      ids.tAr = await task('Task archived chain', 'resources', ids.arSub);
      ids.eAr = await event('Event archived chain', 'resources', ids.arSub);
      // own state inside a hidden chain: trashed / archived itself before its folders (own wins)
      ids.tOwnTr = await task('Task own trash', 'resources', ids.trSub);
      ids.tOwnAr = await task('Task own archive', 'resources', ids.arSub);
      ids.tIn = await task('Inbox task', 'inbox', null);
      ids.eIn = await event('Inbox event', 'inbox', null);
      ids.doc = await one(
        `insert into documents (space_id, home, folder_id, title) values ($1, 'resources', $2, 'Doc') returning id`,
        [ids.sp, ids.f],
      );
      ids.pr = await one(`insert into projects (space_id, title) values ($1, 'P') returning id`, [
        ids.sp,
      ]);
      ids.ar = await one(`insert into areas (space_id, title) values ($1, 'A') returning id`, [
        ids.sp,
      ]);
      // each fixture last edited by A
      for (const t of ['tRoot', 'tF', 'tTr', 'tAr', 'tOwnTr', 'tOwnAr', 'tIn']) {
        await c.query(`update tasks set title = title || ' (edited)' where id = $1`, [ids[t]]);
      }
      for (const e of ['eRoot', 'eF', 'eTr', 'eAr', 'eIn']) {
        await c.query(`update events set title = title || ' (edited)' where id = $1`, [ids[e]]);
      }
      // links: folder links to tasks and events (to go), a folder link to a document, project and
      // area links (kept)
      const link = (owner: 'project_id' | 'area_id' | 'folder_id', ownerId: string, item: string) =>
        c.query(`insert into item_links (space_id, ${owner}, item_id) values ($1, $2, $3)`, [
          ids.sp,
          ownerId,
          item,
        ]);
      await link('folder_id', ids.arTop, ids.tRoot);
      await link('folder_id', ids.arTop, ids.eRoot);
      await link('folder_id', ids.trTop, ids.tF);
      await link('folder_id', ids.arTop, ids.doc);
      await link('project_id', ids.pr, ids.tF);
      await link('project_id', ids.pr, ids.eTr);
      await link('area_id', ids.ar, ids.tAr);
      await link('area_id', ids.ar, ids.tIn);
      // A trashes and archives two items itself, then the nearest folders (sub) of each chain;
      // B, later, the topmost ones: the topmost (B, its time) must win over the nearest (A)
      await c.query(`update tasks set deleted_at = now() - interval '4 days' where id = $1`, [
        ids.tOwnTr,
      ]);
      await c.query(`update tasks set archived_at = now() - interval '6 days' where id = $1`, [
        ids.tOwnAr,
      ]);
      await c.query(`update folders set deleted_at = now() - interval '2 days' where id = $1`, [
        ids.trSub,
      ]);
      await c.query(`update folders set archived_at = now() - interval '5 days' where id = $1`, [
        ids.arSub,
      ]);
      await as(ids.b);
      await c.query(`update folders set deleted_at = now() - interval '1 day' where id = $1`, [
        ids.trTop,
      ]);
      await c.query(`update folders set archived_at = now() - interval '3 days' where id = $1`, [
        ids.arTop,
      ]);
      await as(null);

      const moved = [
        'tRoot',
        'eRoot',
        'tF',
        'eF',
        'tTr',
        'eTr',
        'tAr',
        'eAr',
        'tOwnTr',
        'tOwnAr',
      ].map((k) => ids[k]!);
      before = (
        await c.query<{ id: string; versions: number; revisions: number }>(
          `select x.id, x.version as versions,
                  (select count(*)::int from revisions r where r.entity_id = x.id) as revisions
             from (select id, version from tasks union all select id, version from events) x
            where x.id = any($1)`,
          [moved],
        )
      ).rows;
      logBefore = Number(
        (await c.query<{ n: string }>('select count(*) as n from link_log')).rows[0]!.n,
      );
    }, DB);

    await copyFile(join(MIGRATIONS, '0008_homes.sql'), join(dir, '0008_homes.sql'));
    const res = await migrate({ connectionString: urlFor(DB), dir });
    expect(res.applied).toEqual([{ version: 8, name: 'homes' }]);
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    await admin(async (c) => {
      await c.query(`drop database if exists ${DB}`);
    });
  });

  const q = <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) =>
    admin(async (c) => (await c.query<T>(sql, params)).rows, DB);

  it('moves tasks to Tasks and events to the Calendar, without a folder', async () => {
    const rows = await q<{ id: string; home: string; folder_id: string | null }>(
      `select id, home::text, folder_id from tasks union all select id, home::text, folder_id from events`,
    );
    const home = (k: string) => rows.find((r) => r.id === ids[k]);
    for (const k of ['tRoot', 'tF', 'tTr', 'tAr', 'tOwnTr', 'tOwnAr']) {
      expect(home(k)).toMatchObject({ home: 'tasks', folder_id: null });
    }
    for (const k of ['eRoot', 'eF', 'eTr', 'eAr']) {
      expect(home(k)).toMatchObject({ home: 'calendar', folder_id: null });
    }
    expect(home('tIn')).toMatchObject({ home: 'inbox', folder_id: null });
    expect(home('eIn')).toMatchObject({ home: 'inbox', folder_id: null });
    const [doc] = await q<{ home: string; folder_id: string }>(
      `select home::text, folder_id from documents where id = $1`,
      [ids.doc],
    );
    expect(doc).toEqual({ home: 'resources', folder_id: ids.f });
  });

  it('keeps the trash and archive state of a hidden item, with the folder’s deleter and archiver', async () => {
    const [top] = await q<{ deleted_at: Date; archived_at: Date | null }>(
      `select deleted_at, archived_at from folders where id = $1`,
      [ids.trTop],
    );
    const [arTop] = await q<{ archived_at: Date }>(
      `select archived_at from folders where id = $1`,
      [ids.arTop],
    );
    const rows = await q<{
      id: string;
      deleted_at: Date | null;
      deleted_by: string | null;
      archived_at: Date | null;
      archived_by: string | null;
    }>(
      `select id, deleted_at, deleted_by, archived_at, archived_by from tasks
       union all select id, deleted_at, deleted_by, archived_at, archived_by from events`,
    );
    for (const k of ['tTr', 'eTr']) {
      const r = rows.find((x) => x.id === ids[k])!;
      expect(r.deleted_at?.getTime()).toBe(top!.deleted_at.getTime());
      expect(r.deleted_by).toBe(ids.b);
      expect(r.archived_at).toBeNull();
    }
    for (const k of ['tAr', 'eAr']) {
      const r = rows.find((x) => x.id === ids[k])!;
      expect(r.archived_at?.getTime()).toBe(arTop!.archived_at.getTime());
      expect(r.archived_by).toBe(ids.b);
      expect(r.deleted_at).toBeNull();
    }
    for (const k of ['tRoot', 'eRoot', 'tF', 'eF']) {
      const r = rows.find((x) => x.id === ids[k])!;
      expect(r).toMatchObject({ deleted_at: null, archived_at: null });
    }
    // an item with its own state keeps it (own time, own deleter / archiver A)
    const [sub] = await q<{ sub_tr: Date; sub_ar: Date }>(
      `select (select deleted_at from folders where id = $1) as sub_tr,
              (select archived_at from folders where id = $2) as sub_ar`,
      [ids.trSub, ids.arSub],
    );
    const ownTr = rows.find((x) => x.id === ids.tOwnTr)!;
    expect(ownTr.deleted_by).toBe(ids.a);
    expect(ownTr.deleted_at!.getTime()).toBeLessThan(sub!.sub_tr.getTime());
    expect(ownTr.archived_at).toBeNull();
    const ownAr = rows.find((x) => x.id === ids.tOwnAr)!;
    expect(ownAr.archived_by).toBe(ids.a);
    expect(ownAr.archived_at!.getTime()).toBeLessThan(sub!.sub_ar.getTime());
    expect(ownAr.deleted_at).toBeNull();
  });

  it('keeps project and area links and the document folder link; folder links to tasks and events go, logged', async () => {
    const links = await q<{ owner: string; item_id: string }>(
      `select coalesce(project_id, area_id, folder_id) as owner, item_id from item_links`,
    );
    expect(links).toHaveLength(5);
    expect(links).toEqual(
      expect.arrayContaining([
        { owner: ids.pr, item_id: ids.tF },
        { owner: ids.pr, item_id: ids.eTr },
        { owner: ids.ar, item_id: ids.tAr },
        { owner: ids.ar, item_id: ids.tIn },
        { owner: ids.arTop, item_id: ids.doc },
      ]),
    );
    const log = await q<{
      op: string;
      owner_id: string;
      target_id: string;
      target_type: string;
      created_by: string | null;
    }>(
      `select op::text, owner_id, target_id, target_type::text, created_by from link_log
        order by created_at, id offset $1`,
      [logBefore],
    );
    expect(log).toHaveLength(3);
    expect(log).toEqual(
      expect.arrayContaining([
        {
          op: 'unlinked',
          owner_id: ids.arTop,
          target_id: ids.tRoot,
          target_type: 'task',
          created_by: null,
        },
        {
          op: 'unlinked',
          owner_id: ids.arTop,
          target_id: ids.eRoot,
          target_type: 'event',
          created_by: null,
        },
        {
          op: 'unlinked',
          owner_id: ids.trTop,
          target_id: ids.tF,
          target_type: 'task',
          created_by: null,
        },
      ]),
    );
  });

  it('writes exactly one system revision per moved row and keeps updated_by', async () => {
    for (const b of before) {
      const revs = await q<{
        version: number;
        source: string;
        author_ids: string[];
        contributor_ids: string[];
        created_by: string | null;
        changed_fields: string[];
      }>(
        `select version, source::text, author_ids, contributor_ids, created_by, changed_fields
           from revisions where entity_id = $1 order by version`,
        [b.id],
      );
      expect(revs).toHaveLength(b.revisions + 1);
      const last = revs.at(-1)!;
      expect(last).toMatchObject({
        version: b.versions + 1,
        source: 'system',
        author_ids: [],
        contributor_ids: [],
        created_by: null,
      });
      expect(last.changed_fields).toContain('home');
    }
    const rows = await q<{ updated_by: string }>(
      `select updated_by from tasks where space_id = $1 union all select updated_by from events where space_id = $1`,
      [ids.sp],
    );
    expect(rows.every((r) => r.updated_by === ids.a)).toBe(true);
    const unmoved = await q<{ n: number }>(
      `select count(*)::int as n from revisions where entity_id = any($1) and source = 'system'`,
      [[ids.tIn, ids.eIn, ids.doc]],
    );
    expect(unmoved[0]!.n).toBe(0);
  });

  it('leaves no system marks, a complete registry and one live row per id', async () => {
    expect(await q('select * from system_marks')).toEqual([]);
    const missing = await q(
      `select x.id from (select id, 'document'::entity_kind k, version from documents
                         union all select id, 'task', version from tasks
                         union all select id, 'event', version from events
                         union all select id, 'folder', version from folders) x
         left join entities e on e.id = x.id
        where e.id is null or e.kind <> x.k or e.version <> x.version`,
    );
    expect(missing).toEqual([]);
    // the deferred t9_one_live held at the migration's commit; check its rule again here
    const live = await q(
      `select e.id from entities e
        where e.kind in ('document', 'task', 'event')
          and (select count(*) from (select id from documents where id = e.id and not dormant
                                     union all select id from tasks where id = e.id and not dormant
                                     union all select id from events where id = e.id and not dormant) l) <> 1`,
    );
    expect(live).toEqual([]);
  });
});
