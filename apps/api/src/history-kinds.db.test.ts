import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { startDbHarness, type DbHarness } from './test-utils/db-harness.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('history-kinds.db.test.ts');
const DB_NAME = 'organizer_api_history_kinds_test';

interface Item {
  id: string;
  version: number;
  [k: string]: unknown;
}
interface Summary {
  version: number;
  kind: string;
  entityKind: string;
  changedFields: string[];
}

describe.skipIf(!adminUrl)(
  'history across kinds (capture-classify.md 7, ADR-033; real database)',
  () => {
    let h: DbHarness;
    const today = new Date().toISOString().slice(0, 10);

    beforeAll(async () => {
      h = await startDbHarness(adminUrl!, DB_NAME);
    });
    afterAll(async () => {
      await h?.close();
    });

    async function ok(t: string, method: string, url: string, body?: unknown, status = 200) {
      const res = await h.call(method, url, t, body);
      expect([url, res.statusCode, res.json()]).toEqual([url, status, expect.anything()]);
      return res.json() as Item & Record<string, unknown>;
    }
    const revisionRow = async (id: string, version: number) =>
      (
        await h.q(
          'select op, restored_from, entity_type::text, changed_fields from revisions where entity_id = $1 and version = $2',
          [id, version],
        )
      ).rows[0];
    const revisionCount = async (id: string) =>
      (await h.q('select count(*)::int as n from revisions where entity_id = $1', [id])).rows[0].n;

    it('lists every revision of the id with entityKind; the alias answers the same', async () => {
      const t = await h.team('hk-list');
      const entry = await ok(
        t.editor,
        'POST',
        '/api/inbox-entries',
        {
          spaceId: t.space,
          title: 'Idea',
          description: 'Some text',
        },
        201,
      );
      await ok(t.editor, 'POST', `/api/items/${entry.id}/kind`, { kind: 'task', baseVersion: 1 });
      await ok(t.editor, 'POST', `/api/items/${entry.id}/kind`, {
        kind: 'event',
        baseVersion: 2,
        today,
      });
      const list = (await ok(t.viewer, 'GET', `/api/events/${entry.id}/revisions`)) as unknown as {
        items: Summary[];
        nextCursor: string | null;
      };
      expect(list.nextCursor).toBeNull();
      expect(list.items.map((r) => [r.version, r.entityKind])).toEqual([
        [3, 'event'],
        [2, 'task'],
        [1, 'inbox'],
      ]);
      expect(list.items[0]!.changedFields).toContain('kind');
      expect(list.items[1]!.changedFields).toEqual(['kind']);
      expect(list.items[2]!.changedFields).toEqual([]);
      const alias = await ok(t.viewer, 'GET', `/api/items/${entry.id}/revisions`);
      expect(alias).toEqual(list);

      // pagination across kinds
      const p1 = (await ok(
        t.viewer,
        'GET',
        `/api/items/${entry.id}/revisions?limit=2`,
      )) as unknown as {
        items: Summary[];
        nextCursor: string;
      };
      expect(p1.items.map((r) => r.version)).toEqual([3, 2]);
      const p2 = (await ok(
        t.viewer,
        'GET',
        `/api/events/${entry.id}/revisions?limit=2&cursor=${p1.nextCursor}`,
      )) as unknown as { items: Summary[]; nextCursor: null };
      expect([p2.items.map((r) => r.entityKind), p2.nextCursor]).toEqual([['inbox'], null]);

      // the path kind must be the live kind; a project id on the alias 400; unknown id 404
      expect((await h.call('GET', `/api/tasks/${entry.id}/revisions`, t.viewer)).statusCode).toBe(
        404,
      );
      const project = await ok(
        t.editor,
        'POST',
        '/api/projects',
        { spaceId: t.space, title: 'P' },
        201,
      );
      expect((await h.call('GET', `/api/items/${project.id}/revisions`, t.viewer)).statusCode).toBe(
        400,
      );
      const proj = (await ok(
        t.viewer,
        'GET',
        `/api/projects/${project.id}/revisions`,
      )) as unknown as {
        items: Summary[];
      };
      expect(proj.items[0]!.entityKind).toBe('project');
      const none = '00000000-0000-4000-8000-000000000000';
      expect((await h.call('GET', `/api/items/${none}/revisions`, t.viewer)).statusCode).toBe(404);
      const outsider = await h.mint('hk-list-outsider');
      expect((await h.call('GET', `/api/items/${entry.id}/revisions`, outsider)).statusCode).toBe(
        404,
      );
    });

    it('a revision of a kind the item no longer has, in its own shape plus entityKind', async () => {
      const t = await h.team('hk-detail');
      const entry = await ok(
        t.editor,
        'POST',
        '/api/inbox-entries',
        {
          spaceId: t.space,
          title: 'Idea',
          description: 'Body',
        },
        201,
      );
      await ok(t.editor, 'POST', `/api/items/${entry.id}/kind`, {
        kind: 'task',
        baseVersion: 1,
        fields: { dueDate: '2027-03-04' },
      });
      await ok(t.editor, 'POST', `/api/items/${entry.id}/kind`, {
        kind: 'document',
        baseVersion: 2,
      });
      const v1 = await ok(t.viewer, 'GET', `/api/documents/${entry.id}/revisions/1`);
      expect(v1).toMatchObject({
        version: 1,
        entityKind: 'inbox',
        snapshot: { id: entry.id, title: 'Idea', description: 'Body', home: 'inbox' },
      });
      const v2 = await ok(t.viewer, 'GET', `/api/items/${entry.id}/revisions/2`);
      expect(v2).toMatchObject({
        entityKind: 'task',
        snapshot: { title: 'Idea', description: 'Body', dueDate: '2027-03-04', status: 'todo' },
      });
      const v3 = await ok(t.viewer, 'GET', `/api/items/${entry.id}/revisions/3`);
      expect(v3.entityKind).toBe('document');
      expect(v3.snapshot).not.toHaveProperty('content');
      expect(v3.snapshot).not.toHaveProperty('plainText');
      expect((await h.call('GET', `/api/items/${entry.id}/revisions/9`, t.viewer)).statusCode).toBe(
        404,
      );
      expect((await h.call('GET', `/api/tasks/${entry.id}/revisions/2`, t.viewer)).statusCode).toBe(
        404,
      );
    });

    it('restore of the same kind: a new version, op restore, no movedToInbox', async () => {
      const t = await h.team('hk-same');
      const task = await ok(t.editor, 'POST', '/api/tasks', { spaceId: t.space, title: 'A' }, 201);
      await ok(t.editor, 'PATCH', `/api/tasks/${task.id}`, { baseVersion: 1, title: 'B' });
      const res = await ok(t.editor, 'POST', `/api/tasks/${task.id}/revisions/1/restore`, {
        baseVersion: 2,
      });
      expect(res).toMatchObject({ title: 'A', version: 3, home: 'tasks' });
      expect(res).not.toHaveProperty('movedToInbox');
      expect(await revisionRow(task.id, 3)).toMatchObject({
        op: 'restore',
        restored_from: 1,
        entity_type: 'task',
      });
      const list = (await ok(t.editor, 'GET', `/api/tasks/${task.id}/revisions`)) as unknown as {
        items: Summary[];
      };
      expect(list.items[0]).toMatchObject({ version: 3, kind: 'restore', entityKind: 'task' });
    });

    it('restore of another kind: one revision, op restore, movedToInbox, one entity.kind_changed', async () => {
      const t = await h.team('hk-other');
      const task = await ok(
        t.editor,
        'POST',
        '/api/tasks',
        {
          spaceId: t.space,
          title: 'Was a task',
          dueDate: '2027-05-06',
        },
        201,
      );
      await ok(t.editor, 'POST', `/api/items/${task.id}/kind`, {
        kind: 'document',
        baseVersion: 1,
      });
      const client = new pg.Client({ connectionString: h.dbUrl });
      await client.connect();
      const got: unknown[] = [];
      client.on('notification', (n) => got.push(JSON.parse(n.payload!)));
      await client.query('listen organizer_changes');
      try {
        const res = await ok(t.editor, 'POST', `/api/documents/${task.id}/revisions/1/restore`, {
          baseVersion: 2,
        });
        expect(res).toMatchObject({
          title: 'Was a task',
          dueDate: '2027-05-06',
          home: 'inbox',
          version: 3,
          movedToInbox: true,
        });
        await new Promise((r) => setTimeout(r, 300));
        expect(got).toEqual([
          { type: 'entity.kind_changed', id: task.id, spaceId: t.space, kind: 'task', version: 3 },
        ]);
      } finally {
        await client.end();
      }
      expect(await revisionCount(task.id)).toBe(3);
      const rev = await revisionRow(task.id, 3);
      expect(rev).toMatchObject({ op: 'restore', restored_from: 1, entity_type: 'task' });
      expect(rev.changed_fields).toContain('kind');
      const list = (await ok(t.editor, 'GET', `/api/items/${task.id}/revisions`)) as unknown as {
        items: Summary[];
      };
      expect(list.items[0]).toMatchObject({ version: 3, kind: 'restore', entityKind: 'task' });
    });

    it('document restore is metadata only: the title comes back, the text is untouched', async () => {
      const t = await h.team('hk-doc');
      const doc = await ok(
        t.editor,
        'POST',
        '/api/documents',
        { spaceId: t.space, title: 'D1' },
        201,
      );
      await ok(t.editor, 'PATCH', `/api/documents/${doc.id}`, { baseVersion: 1, title: 'D2' });
      const before = (
        await h.q('select content, plain_text, ydoc from documents where id = $1', [doc.id])
      ).rows[0];
      const res = await ok(t.editor, 'POST', `/api/documents/${doc.id}/revisions/1/restore`, {
        baseVersion: 2,
      });
      expect(res).toMatchObject({ title: 'D1', version: 3, home: 'resources' });
      expect(res).not.toHaveProperty('content');
      const after = (
        await h.q('select content, plain_text, ydoc from documents where id = $1', [doc.id])
      ).rows[0];
      expect(after).toEqual(before);
      expect(await revisionRow(doc.id, 3)).toMatchObject({
        op: 'restore',
        entity_type: 'document',
      });
    });

    it('restore of a dormant kind after two type changes: task → document → event → the task again', async () => {
      const t = await h.team('hk-twice');
      const task = await ok(
        t.editor,
        'POST',
        '/api/tasks',
        {
          spaceId: t.space,
          title: 'Task one',
          description: 'Notes',
          dueDate: '2027-07-08',
          assigneeId: t.ownerId,
        },
        201,
      );
      await ok(t.editor, 'POST', `/api/items/${task.id}/kind`, {
        kind: 'document',
        baseVersion: 1,
      });
      await ok(t.editor, 'POST', `/api/items/${task.id}/kind`, {
        kind: 'event',
        baseVersion: 2,
        today,
      });
      // stale and too high first: nothing changes
      expect(
        (
          await h.call('POST', `/api/events/${task.id}/revisions/1/restore`, t.editor, {
            baseVersion: 2,
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await h.call('POST', `/api/events/${task.id}/revisions/1/restore`, t.editor, {
            baseVersion: 4,
          })
        ).statusCode,
      ).toBe(422);
      expect(
        (
          await h.call('POST', `/api/events/${task.id}/revisions/1/restore`, t.viewer, {
            baseVersion: 3,
          })
        ).statusCode,
      ).toBe(403);
      const res = await ok(t.editor, 'POST', `/api/events/${task.id}/revisions/1/restore`, {
        baseVersion: 3,
      });
      expect(res).toMatchObject({
        id: task.id,
        title: 'Task one',
        description: 'Notes',
        dueDate: '2027-07-08',
        assigneeId: t.ownerId,
        status: 'todo',
        home: 'inbox',
        version: 4,
        movedToInbox: true,
      });
      expect((await h.call('GET', `/api/tasks/${task.id}`, t.viewer)).statusCode).toBe(200);
      expect((await h.call('GET', `/api/events/${task.id}`, t.viewer)).statusCode).toBe(404);
      // 0013 / #28: any live switchable entity can be opened as a document
      expect((await h.call('GET', `/api/documents/${task.id}`, t.viewer)).statusCode).toBe(200);
      expect(await revisionCount(task.id)).toBe(4);
      expect(await revisionRow(task.id, 4)).toMatchObject({
        op: 'restore',
        restored_from: 1,
        entity_type: 'task',
      });
      const { rows } = await h.q('select kind::text from entities where id = $1', [task.id]);
      expect(rows[0].kind).toBe('task');
      const list = (await ok(t.viewer, 'GET', `/api/tasks/${task.id}/revisions`)) as unknown as {
        items: Summary[];
      };
      expect(list.items.map((r) => r.entityKind)).toEqual(['task', 'event', 'document', 'task']);
    });
  },
);
