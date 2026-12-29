import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { startDbHarness, type DbHarness } from './test-utils/db-harness.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('kind-change.db.test.ts');
const DB_NAME = 'organizer_api_kind_test';

interface Item {
  id: string;
  spaceId: string;
  version: number;
  home: string;
  folderId: string | null;
  title: string;
  [k: string]: unknown;
}
interface KindResult {
  item: Item;
  previousKind: string;
  carried: string[];
  warnings: string[];
}

describe.skipIf(!adminUrl)(
  'type change and Send (capture-classify.md 5.2–5.4, 7; real database)',
  () => {
    let h: DbHarness;
    const today = new Date().toISOString().slice(0, 10);

    beforeAll(async () => {
      h = await startDbHarness(adminUrl!, DB_NAME);
    });
    afterAll(async () => {
      await h?.close();
    });

    const post = async (t: string, url: string, body: unknown) => h.call('POST', url, t, body);
    async function create(t: string, path: string, body: object): Promise<Item> {
      const res = await post(t, `/api/${path}`, body);
      expect([res.statusCode, res.json()]).toEqual([201, expect.anything()]);
      return res.json() as Item;
    }
    async function kind(t: string, id: string, body: object, status = 200) {
      const res = await post(t, `/api/items/${id}/kind`, body);
      expect([res.statusCode, res.json()]).toEqual([status, expect.anything()]);
      return res.json() as KindResult & { error?: string; conflictingFields?: string[] };
    }

    it('task → document → task: carry-over the first time, dormant values after, one revision each', async () => {
      const t = await h.team('kc-basic');
      const task = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Write report',
        description: 'First line\nSecond line',
        dueDate: '2026-03-01',
        assigneeId: t.ownerId,
      });
      expect(task.home).toBe('tasks');
      const toDoc = await kind(t.editor, task.id, { kind: 'document', baseVersion: task.version });
      expect(toDoc.previousKind).toBe('task');
      expect(toDoc.carried).toEqual(['title', 'content']);
      expect(toDoc.warnings).toEqual([]);
      expect(toDoc.item).toMatchObject({
        id: task.id,
        title: 'Write report',
        home: 'inbox',
        folderId: null,
        version: task.version + 1,
      });
      expect('status' in toDoc.item).toBe(false);
      expect((await h.call('GET', `/api/tasks/${task.id}`, t.editor)).statusCode).toBe(404);
      expect((await h.call('GET', `/api/documents/${task.id}`, t.editor)).statusCode).toBe(200);
      const { rows } = await h.q('select content, plain_text, ydoc from documents where id = $1', [
        task.id,
      ]);
      expect(rows[0].ydoc).toBeNull();
      expect(rows[0].plain_text).toBe('First line\nSecond line');
      expect((rows[0].content as { type: string }[]).map((b) => b.type)).toEqual([
        'paragraph',
        'paragraph',
      ]);
      const revs = (
        await h.call('GET', `/api/documents/${task.id}/revisions`, t.editor)
      ).json() as {
        items: { version: number; changedFields: string[] }[];
      };
      expect(revs.items[0]).toMatchObject({ version: task.version + 1 });
      expect(revs.items[0]!.changedFields).toEqual(
        expect.arrayContaining(['kind', 'home', 'title']),
      );

      // back with no fields: the task wakes with its values, in the Inbox
      const back = await kind(t.editor, task.id, { kind: 'task', baseVersion: task.version + 1 });
      expect(back.carried).toEqual([]);
      expect(back.item).toMatchObject({
        title: 'Write report',
        description: 'First line\nSecond line',
        dueDate: '2026-03-01',
        assigneeId: t.ownerId,
        home: 'inbox',
        version: task.version + 2,
      });
      const { rows: n } = await h.q(
        'select count(*)::int as n from revisions where entity_id = $1',
        [task.id],
      );
      expect(n[0].n).toBe(task.version + 2);
    });

    it('same kind: 200, nothing changes; refusals: 422, 409 conflict, 403, 404, 400, 409 archived', async () => {
      const t = await h.team('kc-refuse');
      const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
      const same = await kind(t.editor, task.id, { kind: 'task', baseVersion: 1 });
      expect(same.item.version).toBe(1);
      expect(same.previousKind).toBe('task');
      await kind(t.editor, task.id, { kind: 'document', baseVersion: 2 }, 422);
      await kind(t.viewer, task.id, { kind: 'document', baseVersion: 1 }, 403);
      await kind(
        t.editor,
        '00000000-0000-4000-8000-000000000000',
        { kind: 'document', baseVersion: 1 },
        404,
      );
      await kind(t.editor, task.id, { kind: 'project', baseVersion: 1 }, 400);
      await kind(t.editor, task.id, { kind: 'task', baseVersion: 1, fields: { text: 'x' } }, 400);
      const project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      await kind(t.editor, project.id, { kind: 'document', baseVersion: 1 }, 400);

      // stale: a field changed since → that field; the kind changed since → ["kind"]
      await h.call('PATCH', `/api/tasks/${task.id}`, t.owner, { baseVersion: 1, title: 'T2' });
      const c1 = await kind(t.editor, task.id, { kind: 'document', baseVersion: 1 }, 409);
      expect([c1.error, c1.conflictingFields]).toEqual(['conflict', ['title']]);
      await kind(t.owner, task.id, { kind: 'inbox', baseVersion: 2 });
      const c2 = await kind(t.editor, task.id, { kind: 'document', baseVersion: 2 }, 409);
      expect(c2.conflictingFields).toEqual(['kind']);

      // archived 409, trashed 404
      const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'D' });
      expect(
        (await post(t.editor, `/api/documents/${doc.id}/archive`, { baseVersion: 1 })).statusCode,
      ).toBe(200);
      expect((await kind(t.editor, doc.id, { kind: 'task', baseVersion: 2 }, 409)).error).toBe(
        'archived',
      );
      expect((await post(t.editor, `/api/documents/${doc.id}/unarchive`, {})).statusCode).toBe(200);
      expect((await h.call('DELETE', `/api/documents/${doc.id}`, t.editor)).statusCode).toBe(204);
      await kind(t.editor, doc.id, { kind: 'task', baseVersion: 4 }, 404);
    });

    it('fields override the carry-over; an assignee who is not a member 422; ADR-038 defaults; truncation warning', async () => {
      const t = await h.team('kc-fields');
      const e = await create(t.editor, 'inbox-entries', {
        spaceId: t.space,
        text: '\n Buy milk \nand bread',
      });
      const outsider = await h.mint('kc-outsider');
      const outsiderId = ((await h.call('GET', '/api/me', outsider)).json() as { id: string }).id;
      const bad = await kind(
        t.editor,
        e.id,
        { kind: 'task', baseVersion: 1, fields: { assigneeId: outsiderId } },
        422,
      );
      expect(bad.error).toBe('not_a_member');
      const task = await kind(t.editor, e.id, {
        kind: 'task',
        baseVersion: 1,
        fields: { dueDate: '2026-07-01', priority: 2 },
      });
      expect(task.item).toMatchObject({
        title: 'Buy milk',
        description: '\n Buy milk \nand bread',
        dueDate: '2026-07-01',
        priority: 2,
        status: 'todo',
      });
      expect(task.carried).toEqual(['title', 'description']);

      // event without a date source: all-day on today
      const e2 = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'Lunch' });
      const ev = await kind(t.editor, e2.id, { kind: 'event', baseVersion: 1, today });
      expect(ev.item).toMatchObject({
        title: 'Lunch',
        allDay: true,
        startDate: today,
        endDate: today,
      });
      // timed through fields
      const e3 = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'Call' });
      const timed = await kind(t.editor, e3.id, {
        kind: 'event',
        baseVersion: 1,
        fields: {
          allDay: false,
          startLocal: '2026-08-01T10:00',
          endLocal: '2026-08-01T11:00',
          timezone: 'Europe/Berlin',
        },
      });
      expect(timed.item).toMatchObject({
        allDay: false,
        startLocal: '2026-08-01T10:00',
        timezone: 'Europe/Berlin',
        startsAt: '2026-08-01T08:00:00.000Z',
      });
      await kind(
        t.editor,
        e3.id,
        { kind: 'task', baseVersion: 2, fields: { dueDate: 'nope' } },
        400,
      );

      // a document text over 10 000 code points into an inbox entry: cut on a line, warning
      const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'Long' });
      await h.q('update documents set plain_text = $2 where id = $1', [
        doc.id,
        `${'a'.repeat(9990)}\n${'b'.repeat(50)}`,
      ]);
      const cut = await kind(t.editor, doc.id, { kind: 'inbox', baseVersion: 1 });
      expect(cut.warnings).toEqual(['description_truncated']);
      expect(cut.item.text).toBe('a'.repeat(9990));
    });

    it('one entity.kind_changed notification and no per-kind message', async () => {
      const t = await h.team('kc-notify');
      const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Notify' });
      const u = new URL(adminUrl!);
      u.pathname = `/${DB_NAME}`;
      const client = new pg.Client({ connectionString: u.toString() });
      await client.connect();
      const got: unknown[] = [];
      client.on('notification', (n) => got.push(JSON.parse(n.payload!)));
      await client.query('listen organizer_changes');
      try {
        await kind(t.editor, task.id, { kind: 'event', baseVersion: 1, today });
        await new Promise((r) => setTimeout(r, 300));
        expect(got).toEqual([
          { type: 'entity.kind_changed', id: task.id, spaceId: t.space, kind: 'event', version: 2 },
        ]);
      } finally {
        await client.end();
      }
    });

    it('Send: task → Tasks, document → a folder, refusals; send-batch per entry', async () => {
      const t = await h.team('kc-send');
      const e = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'Plan' });
      const notYet = await post(t.editor, `/api/items/${e.id}/send`, { baseVersion: 1 });
      expect([notYet.statusCode, notYet.json()]).toEqual([422, { error: 'not_classified' }]);
      const task = (await kind(t.editor, e.id, { kind: 'task', baseVersion: 1 })).item;
      expect((await post(t.viewer, `/api/items/${e.id}/send`, { baseVersion: 2 })).statusCode).toBe(
        403,
      );
      expect(
        (await post(t.editor, `/api/items/${e.id}/send`, { baseVersion: 2, folderId: null }))
          .statusCode,
      ).toBe(400);
      // another change since baseVersion does not block a Send
      await h.call('PATCH', `/api/tasks/${task.id}`, t.owner, { baseVersion: 2, title: 'Plan 2' });
      const sent = await post(t.editor, `/api/items/${e.id}/send`, { baseVersion: 2 });
      expect([sent.statusCode, sent.json()]).toEqual([
        200,
        expect.objectContaining({ home: 'tasks', title: 'Plan 2', version: 4 }),
      ]);
      const revs = (await h.call('GET', `/api/tasks/${e.id}/revisions`, t.editor)).json() as {
        items: { changedFields: string[] }[];
      };
      expect(revs.items[0]!.changedFields).toEqual(['home']);
      const again = await post(t.editor, `/api/items/${e.id}/send`, { baseVersion: 4 });
      expect([again.statusCode, again.json()]).toEqual([409, { error: 'not_in_inbox' }]);

      // a kind change since baseVersion blocks it
      const e2 = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'Doc' });
      await kind(t.editor, e2.id, { kind: 'task', baseVersion: 1 });
      await kind(t.owner, e2.id, { kind: 'document', baseVersion: 2 });
      const stale = await post(t.editor, `/api/items/${e2.id}/send`, { baseVersion: 2 });
      expect([
        stale.statusCode,
        (stale.json() as { conflictingFields: string[] }).conflictingFields,
      ]).toEqual([409, ['kind']]);
      const folder = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const docSent = await post(t.editor, `/api/items/${e2.id}/send`, {
        baseVersion: 3,
        folderId: folder.id,
      });
      expect(docSent.json()).toMatchObject({ home: 'resources', folderId: folder.id });
      const other = await h.team('kc-send-other');
      const foreign = await create(other.owner, 'folders', { spaceId: other.space, title: 'X' });
      const d3 = await create(t.editor, 'documents', {
        spaceId: t.space,
        title: 'D3',
        home: 'inbox',
      });
      expect(
        (await post(t.editor, `/api/items/${d3.id}/send`, { baseVersion: 1, folderId: foreign.id }))
          .statusCode,
      ).toBe(404);

      // batch: each entry on its own
      const ev = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Ev',
        home: 'inbox',
        allDay: true,
        startDate: today,
        endDate: today,
        timezone: 'UTC',
      });
      const batch = await post(t.editor, '/api/items/send-batch', {
        items: [
          { id: ev.id, baseVersion: 1 },
          { id: e.id, baseVersion: 4 },
          { id: d3.id, baseVersion: 1 },
        ],
      });
      expect(batch.statusCode).toBe(200);
      const results = (
        batch.json() as { results: ({ ok: true; item: Item } | { error: string })[] }
      ).results;
      expect(results[0]).toMatchObject({ ok: true, item: { id: ev.id, home: 'calendar' } });
      expect(results[1]).toEqual({ error: 'not_in_inbox' });
      expect(results[2]).toMatchObject({
        ok: true,
        item: { id: d3.id, home: 'resources', folderId: null },
      });
      expect((await post(t.editor, '/api/items/send-batch', { items: [] })).statusCode).toBe(400);
    });

    it('kind-batch: mixed kinds, a conflict in the middle, a viewer per entry, limits', async () => {
      const t = await h.team('kc-kind-batch');
      const a = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'A' });
      const b = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'B' });
      const c = await create(t.editor, 'tasks', { spaceId: t.space, title: 'C', home: 'inbox' });
      // b changed since version 1: its entry conflicts, the others succeed
      await kind(t.owner, b.id, { kind: 'document', baseVersion: 1 });
      const res = await post(t.editor, '/api/items/kind-batch', {
        today,
        items: [
          { id: a.id, kind: 'event', baseVersion: 1 },
          { id: b.id, kind: 'task', baseVersion: 1 },
          { id: c.id, kind: 'document', baseVersion: c.version },
        ],
      });
      expect(res.statusCode).toBe(200);
      const results = (res.json() as { results: Record<string, unknown>[] }).results;
      expect(results[0]).toMatchObject({
        ok: true,
        previousKind: 'inbox',
        item: { id: a.id, home: 'inbox', allDay: true, startDate: today },
      });
      expect(results[1]).toMatchObject({ error: 'conflict', current: { id: b.id } });
      expect(results[2]).toMatchObject({
        ok: true,
        previousKind: 'task',
        item: { id: c.id, home: 'inbox', title: 'C' },
      });
      expect((await h.call('GET', `/api/events/${a.id}`, t.editor)).statusCode).toBe(200);
      expect((await h.call('GET', `/api/documents/${b.id}`, t.editor)).statusCode).toBe(200);

      const viewer = await post(t.viewer, '/api/items/kind-batch', {
        today,
        items: [{ id: a.id, kind: 'task', baseVersion: 2 }],
      });
      expect([viewer.statusCode, viewer.json()]).toEqual([
        200,
        { results: [{ error: 'forbidden' }] },
      ]);
      expect((await post(t.editor, '/api/items/kind-batch', { items: [] })).statusCode).toBe(400);
      const many = Array.from({ length: 101 }, () => ({
        id: a.id,
        kind: 'task',
        baseVersion: 2,
      }));
      expect((await post(t.editor, '/api/items/kind-batch', { items: many })).statusCode).toBe(400);
      expect(
        (
          await post(t.editor, '/api/items/kind-batch', {
            items: [{ id: a.id, kind: 'project', baseVersion: 2 }],
          })
        ).statusCode,
      ).toBe(400);
    });

    it('restore of a revision of another kind: a type change into the Inbox, op restore', async () => {
      const t = await h.team('kc-restore');
      const task = await create(t.editor, 'tasks', {
        spaceId: t.space,
        title: 'Restore me',
        dueDate: '2026-02-02',
      });
      await kind(t.editor, task.id, { kind: 'document', baseVersion: 1 });
      await h.call('PATCH', `/api/documents/${task.id}`, t.editor, {
        baseVersion: 2,
        title: 'Renamed',
      });
      const stale = await post(t.editor, `/api/documents/${task.id}/revisions/1/restore`, {
        baseVersion: 2,
      });
      expect(stale.statusCode).toBe(409);
      const res = await post(t.editor, `/api/documents/${task.id}/revisions/1/restore`, {
        baseVersion: 3,
      });
      expect([res.statusCode, res.json()]).toEqual([
        200,
        expect.objectContaining({
          id: task.id,
          title: 'Restore me',
          dueDate: '2026-02-02',
          home: 'inbox',
          version: 4,
          movedToInbox: true,
        }),
      ]);
      const { rows } = await h.q(
        'select op, restored_from, entity_type, changed_fields from revisions where entity_id = $1 and version = 4',
        [task.id],
      );
      expect(rows[0]).toMatchObject({ op: 'restore', restored_from: 1, entity_type: 'task' });
      expect(rows[0].changed_fields).toContain('kind');
      const { rows: n } = await h.q(
        'select count(*)::int as n from revisions where entity_id = $1',
        [task.id],
      );
      expect(n[0].n).toBe(4);
    });

    it('links survive and are deleted by id whatever the kind; Activity names the item as it is now', async () => {
      const t = await h.team('kc-links');
      const project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const e = await create(t.editor, 'inbox-entries', {
        spaceId: t.space,
        text: 'untitled first line\nmore',
      });
      const link = await post(t.editor, '/api/links', {
        from: { type: 'project', id: project.id },
        to: { type: 'inbox', id: e.id },
      });
      expect(link.statusCode).toBe(201);
      const feed1 = (await h.call('GET', `/api/activity?spaceId=${t.space}`, t.editor)).json() as {
        items: { kind: string; target: { type: string; id: string; firstLine?: string } }[];
      };
      expect(feed1.items.find((i) => i.target.id === e.id)?.target).toMatchObject({
        type: 'inbox',
        firstLine: 'untitled first line',
      });
      await kind(t.editor, e.id, { kind: 'task', baseVersion: 1 });
      const links = (await h.call('GET', `/api/projects/${project.id}/links`, t.editor)).json() as {
        items: { type: string; id: string }[];
      };
      expect(links.items).toEqual([expect.objectContaining({ type: 'task', id: e.id })]);
      const feed = (await h.call('GET', `/api/activity?spaceId=${t.space}`, t.editor)).json() as {
        items: {
          kind: string;
          details: { changedFields?: string[] };
          target: { type: string; id: string };
        }[];
      };
      const edited = feed.items.find((i) => i.kind === 'edited' && i.target.id === e.id);
      expect(edited?.details.changedFields).toEqual(expect.arrayContaining(['kind']));
      expect(
        feed.items.filter((i) => i.target.id === e.id).every((i) => i.target.type === 'task'),
      ).toBe(true);
      const linkId = (link.json() as { id: string }).id;
      expect((await h.call('DELETE', `/api/links/${linkId}`, t.editor)).statusCode).toBe(204);
    });

    it('a timed event needs a zone: 400 without fields.timezone or a dormant event; all-day keeps UTC', async () => {
      const t = await h.team('kc-zone');
      const e = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'Call' });
      const bad = await kind(
        t.editor,
        e.id,
        {
          kind: 'event',
          baseVersion: 1,
          fields: { allDay: false, startLocal: '2026-08-01T10:00', endLocal: '2026-08-01T11:00' },
        },
        400,
      );
      expect(bad.error).toBe('invalid_request');
      const allDay = await kind(t.editor, e.id, { kind: 'event', baseVersion: 1, today });
      expect(allDay.item).toMatchObject({ allDay: true, timezone: 'UTC' });
      // a dormant event row brings its zone: timed again without fields.timezone
      const ev = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Meet',
        startLocal: '2026-08-01T10:00',
        endLocal: '2026-08-01T11:00',
        timezone: 'Europe/Berlin',
      });
      const toTask = await kind(t.editor, ev.id, { kind: 'task', baseVersion: ev.version });
      const back = await kind(t.editor, ev.id, {
        kind: 'event',
        baseVersion: toTask.item.version,
        fields: { startLocal: '2026-08-02T10:00', endLocal: '2026-08-02T11:00' },
      });
      expect(back.item).toMatchObject({
        timezone: 'Europe/Berlin',
        startLocal: '2026-08-02T10:00',
      });
    });

    it('a woken series whose start the fields move: its overrides follow (editExceptions)', async () => {
      const t = await h.team('kc-series');
      const ev = await create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Weekly',
        startLocal: '2027-03-01T09:00',
        endLocal: '2027-03-01T10:00',
        timezone: 'UTC',
        rrule: 'FREQ=WEEKLY;COUNT=5',
      });
      const occ = await h.call(
        'PATCH',
        `/api/events/${ev.id}/occurrences/2027-03-08T09:00`,
        t.editor,
        {
          baseVersion: ev.version,
          scope: 'this',
          title: 'Special',
        },
      );
      expect(occ.statusCode).toBe(200);
      const v = (occ.json() as { event: Item }).event.version;
      const toTask = await kind(t.editor, ev.id, { kind: 'task', baseVersion: v });
      const back = await kind(t.editor, ev.id, {
        kind: 'event',
        baseVersion: toTask.item.version,
        fields: { startLocal: '2027-03-01T10:00', endLocal: '2027-03-01T11:00' },
      });
      expect(back.item.exceptions).toEqual({
        '2027-03-08T10:00': { fields: { title: 'Special' } },
      });
    });

    it('deleting a link by id: an end trashed, archived, or hidden by a type change', async () => {
      const t = await h.team('kc-unlink');
      const project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
      const folder = await create(t.editor, 'folders', { spaceId: t.space, title: 'F' });
      const link = async (from: object, to: object) => {
        const res = await post(t.editor, '/api/links', { from, to });
        expect(res.statusCode).toBe(201);
        return (res.json() as { id: string }).id;
      };
      const trashed = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
      const l1 = await link({ type: 'project', id: project.id }, { type: 'task', id: trashed.id });
      expect((await h.call('DELETE', `/api/tasks/${trashed.id}`, t.editor)).statusCode).toBe(204);
      expect((await h.call('DELETE', `/api/links/${l1}`, t.editor)).statusCode).toBe(204);

      const arch = await create(t.editor, 'tasks', { spaceId: t.space, title: 'A' });
      const l2 = await link({ type: 'project', id: project.id }, { type: 'task', id: arch.id });
      const a = await post(t.editor, `/api/tasks/${arch.id}/archive`, {
        baseVersion: arch.version,
      });
      expect(a.statusCode).toBe(200);
      expect((await h.call('DELETE', `/api/links/${l2}`, t.editor)).statusCode).toBe(204);

      // a folder link of a document; the document becomes a task (the link stays, hidden)
      const doc = await create(t.editor, 'documents', {
        spaceId: t.space,
        home: 'resources',
        title: 'D',
      });
      const l3 = await link({ type: 'folder', id: folder.id }, { type: 'document', id: doc.id });
      await kind(t.editor, doc.id, { kind: 'task', baseVersion: doc.version });
      const { rows } = await h.q('select count(*)::int as n from item_links where id = $1', [l3]);
      expect(rows[0].n).toBe(1);
      expect((await h.call('DELETE', `/api/links/${l3}`, t.editor)).statusCode).toBe(204);
      const after = await h.q('select count(*)::int as n from item_links where id = $1', [l3]);
      expect(after.rows[0].n).toBe(0);
    });

    describe('two sessions: a write racing a type change (409 conflict ["kind"], not 403)', () => {
      /** A raw session holding a type change uncommitted (the API's request waits on its locks). */
      async function holdKindChange(id: string, kindTo: string, by: string, values: object) {
        const c = new pg.Client({ connectionString: h.dbUrl });
        await c.connect();
        await c.query('begin');
        await c.query(`select set_config('app.user_id', $1, true)`, [by]);
        await c.query(
          `select change_item_kind($1, $2::entity_type, (select version from entities where id = $1), $3::jsonb)`,
          [id, kindTo, JSON.stringify(values)],
        );
        return c;
      }
      /** Resolves once a backend waits on a lock (the request is blocked behind the held change). */
      async function waitBlocked() {
        for (let i = 0; i < 100; i++) {
          const { rows } = await h.q(
            `select count(*)::int as n from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`,
          );
          if (rows[0].n > 0) return;
          await new Promise((r) => setTimeout(r, 20));
        }
        throw new Error('the request never waited on a lock');
      }

      it('two concurrent type changes: the second gets 409 ["kind"]', async () => {
        const t = await h.team('kc-race1');
        const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Race' });
        const c = await holdKindChange(task.id, 'document', t.editorId, { title: 'Race' });
        try {
          const pending = post(t.editor, `/api/items/${task.id}/kind`, {
            kind: 'event',
            baseVersion: task.version,
            today,
          });
          await waitBlocked();
          await c.query('commit');
          const res = await pending;
          expect([res.statusCode, res.json()]).toEqual([
            409,
            expect.objectContaining({ error: 'conflict', conflictingFields: ['kind'] }),
          ]);
        } finally {
          await c.end();
        }
        const { rows } = await h.q('select kind::text as k from entities where id = $1', [task.id]);
        expect(rows[0].k).toBe('document');
      });

      it('a PATCH racing a type change gets 409 ["kind"]', async () => {
        const t = await h.team('kc-race2');
        const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Race' });
        const c = await holdKindChange(task.id, 'document', t.editorId, { title: 'Race' });
        try {
          const pending = h.call('PATCH', `/api/tasks/${task.id}`, t.editor, {
            baseVersion: task.version,
            title: 'Renamed',
          });
          await waitBlocked();
          await c.query('commit');
          const res = await pending;
          expect([res.statusCode, res.json()]).toEqual([
            409,
            expect.objectContaining({ error: 'conflict', conflictingFields: ['kind'] }),
          ]);
        } finally {
          await c.end();
        }
      });

      it('link_check waits for a type change and checks the new kind', async () => {
        const t = await h.team('kc-race3');
        const project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
        const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'L' });
        const c = await holdKindChange(task.id, 'document', t.editorId, { title: 'L' });
        const b = new pg.Client({ connectionString: h.dbUrl });
        await b.connect();
        try {
          // the waiting session as the API runs it: organizer_app with app.user_id
          await b.query('begin');
          await b.query('set local role organizer_app');
          await b.query(`select set_config('app.user_id', $1, true)`, [t.editorId]);
          const pending = b.query(
            'insert into item_links (space_id, project_id, item_id) values ($1, $2, $3)',
            [t.space, project.id, task.id],
          );
          await waitBlocked();
          await c.query('commit');
          await pending;
          const { rows } = await b.query(
            `select target_type::text as tt from link_log where owner_id = $1 and target_id = $2`,
            [project.id, task.id],
          );
          expect(rows[0].tt).toBe('document');
          await b.query('commit');
        } finally {
          await c.end();
          await b.end();
        }
      });
    });
  },
);
