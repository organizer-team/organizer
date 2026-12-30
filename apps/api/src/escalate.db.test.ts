import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { startDbHarness, type DbHarness, type Team } from './test-utils/db-harness.js';

// Superuser admin connection (scratch server only); never DATABASE_URL.
const adminUrl = dbTestAdminUrl('escalate.db.test.ts');
const DB_NAME = 'organizer_api_escalate_test';

interface Item {
  id: string;
  version: number;
  home: string;
  [k: string]: unknown;
}
interface Escalated {
  project?: {
    id: string;
    title: string;
    status: string;
    description: string;
    deadline: string | null;
  };
  area?: { id: string; title: string; description: string };
  link: { id: string; from: { type: string; id: string }; to: { type: string; id: string } };
  item: Item;
  error?: string;
  conflictingFields?: string[];
}

describe.skipIf(!adminUrl)('escalate (capture-classify.md 5.5, ADR-032; real database)', () => {
  let h: DbHarness;

  beforeAll(async () => {
    h = await startDbHarness(adminUrl!, DB_NAME);
  });
  afterAll(async () => {
    await h?.close();
  });

  async function create(t: string, path: string, body: object): Promise<Item> {
    const res = await h.call('POST', `/api/${path}`, t, body);
    expect([path, res.statusCode, res.json()]).toEqual([path, 201, expect.anything()]);
    return res.json() as Item;
  }
  async function escalate(t: string, id: string, body: object, status = 201): Promise<Escalated> {
    const res = await h.call('POST', `/api/items/${id}/escalate`, t, body);
    expect([res.statusCode, res.json()]).toEqual([status, expect.anything()]);
    return res.json() as Escalated;
  }
  /** Projects, areas and item links of the space (nothing may be created by a failed escalate). */
  const counts = async (space: string) =>
    (
      await h.q(
        `select (select count(*)::int from projects where space_id = $1) as projects,
                (select count(*)::int from areas where space_id = $1) as areas,
                (select count(*)::int from item_links where space_id = $1) as links,
                (select count(*)::int from link_log where space_id = $1) as log`,
        [space],
      )
    ).rows[0];

  const makers: Record<string, (t: Team) => Promise<Item>> = {
    inbox: (t) =>
      create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'Entry', description: 'a\nb' }),
    document: (t) => create(t.editor, 'documents', { spaceId: t.space, title: 'Doc' }),
    task: (t) =>
      create(t.editor, 'tasks', { spaceId: t.space, title: 'Task', dueDate: '2027-01-02' }),
    event: (t) =>
      create(t.editor, 'events', {
        spaceId: t.space,
        title: 'Event',
        allDay: true,
        startDate: '2027-01-02',
        endDate: '2027-01-02',
        timezone: 'UTC',
      }),
  };

  for (const kind of ['inbox', 'document', 'task', 'event'] as const) {
    for (const to of ['project', 'area'] as const) {
      it(`${kind} → ${to}: created appended, linked (link_log, appended), the item ${kind === 'inbox' ? 'now a document' : 'unchanged'}`, async () => {
        const t = await h.team(`esc-${kind}-${to}`);
        const item = await makers[kind]!(t);
        const existing =
          to === 'project'
            ? await create(t.editor, 'projects', { spaceId: t.space, title: 'Earlier' })
            : await create(t.editor, 'areas', { spaceId: t.space, title: 'Earlier' });
        const out = await escalate(t.editor, item.id, {
          to,
          title: 'Grown',
          description: 'Bigger now',
          ...(kind === 'inbox' ? { baseVersion: item.version } : { baseVersion: 99 }),
        });
        const container = (to === 'project' ? out.project : out.area)!;
        expect(to === 'project' ? out.area : out.project).toBeUndefined();
        expect(container).toMatchObject({ title: 'Grown', description: 'Bigger now' });
        if (to === 'project')
          expect(out.project).toMatchObject({ status: 'active', deadline: null });
        const expectedKind = kind === 'inbox' ? 'document' : kind;
        expect(out.link).toMatchObject({
          from: { type: to, id: container.id },
          to: { type: expectedKind, id: item.id },
        });
        expect(out.item).toMatchObject({
          id: item.id,
          home: item.home,
          version: kind === 'inbox' ? item.version + 1 : item.version,
        });
        // appended after the earlier one
        const table = to === 'project' ? 'projects' : 'areas';
        const { rows: pos } = await h.q(
          // the manual order (0011): column, position; the new one went to the emptier right column
          `select id, position from ${table} where space_id = $1 order by "column", position collate "C"`,
          [t.space],
        );
        expect(pos.map((r) => r.id)).toEqual([existing.id, container.id]);
        const { rows: log } = await h.q(
          'select op, owner_type::text, target_type::text from link_log where target_id = $1',
          [item.id],
        );
        expect(log).toEqual([{ op: 'linked', owner_type: to, target_type: expectedKind }]);
        const links = await h.call('GET', `/api/${table}/${container.id}/links`, t.viewer);
        expect((links.json() as { items: { id: string }[] }).items.map((i) => i.id)).toEqual([
          item.id,
        ]);
        const { rows: ent } = await h.q('select kind::text, version from entities where id = $1', [
          item.id,
        ]);
        expect(ent[0]).toEqual({ kind: expectedKind, version: out.item.version });
      });
    }
  }

  it('inbox entry → document: one kind-change revision, carry-over content, in the Inbox', async () => {
    const t = await h.team('esc-inbox-doc');
    const entry = await create(t.editor, 'inbox-entries', {
      spaceId: t.space,
      title: '',
      description: 'First line\nSecond line',
    });
    const out = await escalate(t.editor, entry.id, {
      to: 'project',
      title: 'From the entry',
      deadline: '2027-02-03',
      baseVersion: 1,
    });
    expect(out.project).toMatchObject({ deadline: '2027-02-03', status: 'active' });
    expect(out.item).toMatchObject({
      id: entry.id,
      title: '',
      home: 'inbox',
      version: 2,
    });
    expect(out.item).not.toHaveProperty('text');
    const { rows } = await h.q('select plain_text, ydoc, content from documents where id = $1', [
      entry.id,
    ]);
    expect(rows[0].plain_text).toBe('First line\nSecond line');
    expect(rows[0].ydoc).toBeNull();
    expect((rows[0].content as unknown[]).length).toBe(2);
    const { rows: revs } = await h.q(
      'select version, entity_type::text, changed_fields from revisions where entity_id = $1 order by version',
      [entry.id],
    );
    expect(revs.map((r) => [r.version, r.entity_type])).toEqual([
      [1, 'inbox'],
      [2, 'document'],
    ]);
    expect(revs[1].changed_fields).toContain('kind');
    expect((await h.call('GET', `/api/inbox-entries/${entry.id}`, t.viewer)).statusCode).toBe(404);
  });

  it('inbox entry: baseVersion missing 400, stale 409 conflict, too high 422; nothing created', async () => {
    const t = await h.team('esc-base');
    const entry = await create(t.editor, 'inbox-entries', { spaceId: t.space, description: 'x' });
    const before = await counts(t.space);
    expect((await escalate(t.editor, entry.id, { to: 'area', title: 'A' }, 400)).error).toBe(
      'invalid_request',
    );
    await escalate(t.editor, entry.id, { to: 'area', title: 'A', baseVersion: 2 }, 422);
    await h.call('PATCH', `/api/inbox-entries/${entry.id}`, t.owner, {
      baseVersion: 1,
      description: 'y',
    });
    const stale = await escalate(
      t.editor,
      entry.id,
      { to: 'area', title: 'A', baseVersion: 1 },
      409,
    );
    expect([stale.error, stale.conflictingFields]).toEqual(['conflict', ['description']]);
    expect(await counts(t.space)).toEqual(before);
    const { rows } = await h.q('select kind::text, version from entities where id = $1', [
      entry.id,
    ]);
    expect(rows[0]).toEqual({ kind: 'inbox', version: 2 });
  });

  it('a failure creates nothing: bad areaIds roll back the type change, the project and the link', async () => {
    const t = await h.team('esc-rollback');
    const other = await h.team('esc-rollback-other');
    const foreignArea = await create(other.editor, 'areas', { spaceId: other.space, title: 'X' });
    const entry = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'E' });
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
    const before = await counts(t.space);
    const missing = '00000000-0000-4000-8000-000000000000';
    await escalate(
      t.editor,
      entry.id,
      { to: 'project', title: 'P', areaIds: [missing], baseVersion: 1 },
      404,
    );
    await escalate(
      t.editor,
      task.id,
      { to: 'project', title: 'P', areaIds: [foreignArea.id] },
      404,
    );
    expect(await counts(t.space)).toEqual(before);
    const { rows } = await h.q('select kind::text, version from entities where id = $1', [
      entry.id,
    ]);
    expect(rows[0]).toEqual({ kind: 'inbox', version: 1 });
    const { rows: revs } = await h.q(
      'select count(*)::int as n from revisions where entity_id = $1',
      [entry.id],
    );
    expect(revs[0].n).toBe(1);

    // a valid area of the space: linked to the new project
    const area = await create(t.editor, 'areas', { spaceId: t.space, title: 'Home' });
    const ok = await escalate(t.editor, task.id, { to: 'project', title: 'P', areaIds: [area.id] });
    const { rows: pa } = await h.q('select area_id from project_areas where project_id = $1', [
      ok.project!.id,
    ]);
    expect(pa).toEqual([{ area_id: area.id }]);
  });

  it('refusals: viewer 403, not visible 404, trashed 404, archived 409, bad bodies 400', async () => {
    const t = await h.team('esc-refuse');
    const doc = await create(t.editor, 'documents', { spaceId: t.space, title: 'D' });
    const before = await counts(t.space);
    expect((await escalate(t.viewer, doc.id, { to: 'area', title: 'A' }, 403)).error).toBe(
      'forbidden',
    );
    const outsider = await h.mint('esc-refuse-outsider');
    await escalate(outsider, doc.id, { to: 'area', title: 'A' }, 404);
    await escalate(
      t.editor,
      '00000000-0000-4000-8000-000000000000',
      { to: 'area', title: 'A' },
      404,
    );
    await escalate(t.editor, doc.id, { to: 'area', title: 'A', deadline: '2027-01-01' }, 400);
    await escalate(t.editor, doc.id, { to: 'area', title: 'A', areaIds: [] }, 400);
    await escalate(t.editor, doc.id, { to: 'folder', title: 'A' }, 400);
    await escalate(t.editor, doc.id, { to: 'area', title: '' }, 400);
    await escalate(t.editor, doc.id, { to: 'area', title: 'A', spaceId: t.space }, 400);
    const project = await create(t.editor, 'projects', { spaceId: t.space, title: 'P' });
    await escalate(t.editor, project.id, { to: 'area', title: 'A' }, 400);
    const afterProject = await counts(t.space);
    expect(afterProject.projects).toBe(before.projects + 1);

    const archivedDoc = await create(t.editor, 'documents', { spaceId: t.space, title: 'Old' });
    const arch = await h.call('POST', `/api/documents/${archivedDoc.id}/archive`, t.editor, {
      baseVersion: 1,
    });
    expect(arch.statusCode).toBe(200);
    expect(
      (await escalate(t.editor, archivedDoc.id, { to: 'project', title: 'P' }, 409)).error,
    ).toBe('archived');
    const archivedEntry = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'E' });
    await h.call('POST', `/api/inbox-entries/${archivedEntry.id}/archive`, t.editor, {
      baseVersion: 1,
    });
    expect(
      (await escalate(t.editor, archivedEntry.id, { to: 'area', title: 'A', baseVersion: 2 }, 409))
        .error,
    ).toBe('archived');
    const { rows: still } = await h.q('select kind::text from entities where id = $1', [
      archivedEntry.id,
    ]);
    expect(still[0].kind).toBe('inbox');
    const trashed = await create(t.editor, 'tasks', { spaceId: t.space, title: 'Gone' });
    await h.call('DELETE', `/api/tasks/${trashed.id}`, t.editor);
    await escalate(t.editor, trashed.id, { to: 'area', title: 'A' }, 404);
    expect(await counts(t.space)).toEqual(afterProject);
  });

  it('areaIds of another space the editor is a member of: 422 cross_space, nothing created', async () => {
    const t = await h.team('esc-cross');
    const me = (await h.call('GET', '/api/me', t.editor)).json() as { personalSpaceId: string };
    const ownArea = await create(t.editor, 'areas', { spaceId: me.personalSpaceId, title: 'Mine' });
    const entry = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'E' });
    const before = await counts(t.space);
    const res = await escalate(
      t.editor,
      entry.id,
      { to: 'project', title: 'P', areaIds: [ownArea.id], baseVersion: 1 },
      422,
    );
    expect(res.error).toBe('cross_space');
    expect(await counts(t.space)).toEqual(before);
    const { rows } = await h.q('select kind::text, version from entities where id = $1', [
      entry.id,
    ]);
    expect(rows[0]).toEqual({ kind: 'inbox', version: 1 });
  });

  it('live messages: entity.kind_changed, project.created and link.created (area.created for an area)', async () => {
    const t = await h.team('esc-live');
    const entry = await create(t.editor, 'inbox-entries', { spaceId: t.space, title: 'E' });
    const task = await create(t.editor, 'tasks', { spaceId: t.space, title: 'T' });
    const client = new pg.Client({ connectionString: h.dbUrl });
    await client.connect();
    const got: { type: string; id: string }[] = [];
    client.on('notification', (n) =>
      got.push(JSON.parse(n.payload!) as { type: string; id: string }),
    );
    await client.query('listen organizer_changes');
    try {
      const a = await escalate(t.editor, entry.id, { to: 'project', title: 'P', baseVersion: 1 });
      await new Promise((r) => setTimeout(r, 300));
      expect(got.map((m) => [m.type, m.id]).sort()).toEqual(
        [
          ['entity.kind_changed', entry.id],
          ['link.created', a.link.id],
          ['project.created', a.project!.id],
        ].sort(),
      );
      got.length = 0;
      const b = await escalate(t.editor, task.id, { to: 'area', title: 'A' });
      await new Promise((r) => setTimeout(r, 300));
      expect(got.map((m) => [m.type, m.id]).sort()).toEqual(
        [
          ['area.created', b.area!.id],
          ['link.created', b.link.id],
        ].sort(),
      );
    } finally {
      await client.end();
    }
  });
});
