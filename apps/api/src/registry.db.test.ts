import { dbTestAdminUrl } from '@organizer/db/test-gate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDbHarness, type DbHarness } from './test-utils/db-harness.js';

const adminUrl = dbTestAdminUrl('registry.db.test.ts');
const FIXED_NOW = () => Date.parse('2027-01-10T10:00:00.000Z');

describe.skipIf(!adminUrl)('unified registry API (real database)', () => {
  let h: DbHarness;

  beforeAll(async () => {
    h = await startDbHarness(adminUrl!, 'organizer_test_registry', FIXED_NOW);
  }, 30_000);

  afterAll(async () => {
    await h?.close();
  });

  it('supports entity CRUD, move, archive/unarchive, delete/restore/delete-forever, and revisions', async () => {
    const t = await h.team('ent');

    // Create entity
    const createRes = await h.call('POST', `/api/spaces/${t.space}/entities`, t.owner, {
      title: 'Launch plan',
      paraRole: 'project',
      project: { projectStatus: 'active', deadline: '2027-01-10' },
    });
    expect(createRes.statusCode).toBe(201);
    const entity = createRes.json() as { id: string; version: number; paraRole: string };
    expect(entity.paraRole).toBe('project');
    expect(entity.version).toBe(1);

    // List entities
    const listRes = await h.call(
      'GET',
      `/api/spaces/${t.space}/entities?paraRole=project`,
      t.viewer,
    );
    expect(listRes.statusCode).toBe(200);
    expect((listRes.json() as { items: { id: string }[] }).items.map((i) => i.id)).toContain(
      entity.id,
    );

    // Patch entity + optimistic locking
    const patchRes = await h.call('PATCH', `/api/entities/${entity.id}`, t.editor, {
      baseVersion: entity.version,
      title: 'Launch plan v2',
    });
    expect(patchRes.statusCode).toBe(200);
    const patched = patchRes.json() as { version: number; title: string };
    expect(patched.version).toBe(2);
    expect(patched.title).toBe('Launch plan v2');

    // Stale conflict on same field
    const conflictRes = await h.call('PATCH', `/api/entities/${entity.id}`, t.owner, {
      baseVersion: 1,
      title: 'Stale title',
    });
    expect(conflictRes.statusCode).toBe(409);

    // Revisions & restore
    const revsRes = await h.call('GET', `/api/entities/${entity.id}/revisions`, t.viewer);
    expect(revsRes.statusCode).toBe(200);
    expect((revsRes.json() as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(2);

    const restoreRevRes = await h.call(
      'POST',
      `/api/entities/${entity.id}/revisions/1/restore`,
      t.editor,
      { baseVersion: patched.version },
    );
    expect(restoreRevRes.statusCode).toBe(200);
    const restoredRev = restoreRevRes.json() as { version: number; title: string };
    expect(restoredRev.title).toBe('Launch plan');

    // Archive & unarchive
    const archRes = await h.call('POST', `/api/entities/${entity.id}/archive`, t.owner, {
      baseVersion: restoredRev.version,
    });
    expect(archRes.statusCode).toBe(200);
    const archivedEntity = archRes.json() as { version: number; archivedAt: string | null };
    expect(archivedEntity.archivedAt).not.toBeNull();

    const archList = await h.call('GET', `/api/spaces/${t.space}/archive`, t.viewer);
    expect(archList.statusCode).toBe(200);
    expect((archList.json() as { items: { id: string }[] }).items.map((i) => i.id)).toContain(
      entity.id,
    );

    const unarchRes = await h.call('POST', `/api/entities/${entity.id}/unarchive`, t.owner, {
      baseVersion: archivedEntity.version,
    });
    expect(unarchRes.statusCode).toBe(200);
    const unarchived = unarchRes.json() as { version: number };

    // Delete -> trash -> restore -> delete -> delete-forever
    const delRes = await h.call('POST', `/api/entities/${entity.id}/delete`, t.owner, {
      baseVersion: unarchived.version,
    });
    expect(delRes.statusCode).toBe(200);
    const deleted = delRes.json() as { version: number };

    const trashList = await h.call('GET', `/api/spaces/${t.space}/trash`, t.viewer);
    expect(trashList.statusCode).toBe(200);
    expect((trashList.json() as { items: { id: string }[] }).items.map((i) => i.id)).toContain(
      entity.id,
    );

    const restoreRes = await h.call('POST', `/api/entities/${entity.id}/restore`, t.owner, {
      baseVersion: deleted.version,
    });
    expect(restoreRes.statusCode).toBe(200);
    const restored = restoreRes.json() as { version: number };

    await h.call('POST', `/api/entities/${entity.id}/delete`, t.owner, {
      baseVersion: restored.version,
    });
    const foreverRes = await h.call('POST', `/api/entities/${entity.id}/delete-forever`, t.owner);
    expect(foreverRes.statusCode).toBe(204);
  });

  it('supports task statuses, task instances, multi-assignees, routine completion/undo, logs, and time logs', async () => {
    const t = await h.team('tsk');

    // Default statuses seeded
    const stRes = await h.call('GET', `/api/spaces/${t.space}/task-statuses`, t.viewer);
    expect(stRes.statusCode).toBe(200);
    const statuses = (stRes.json() as { statuses: { id: string; category: string }[] }).statuses;
    expect(statuses.length).toBeGreaterThanOrEqual(2);

    // Create repeating task entity
    const entRes = await h.call('POST', `/api/spaces/${t.space}/entities`, t.owner, {
      title: 'Weekly review',
      isTask: true,
      dueDate: '2027-01-10',
      task: {
        defaultAssigneeIds: [t.ownerId, t.editorId],
        repeatRule: 'FREQ=WEEKLY;INTERVAL=1',
        repeatStart: '2027-01-10',
        repeatMode: 'by_schedule',
      },
    });
    expect(entRes.statusCode).toBe(201);
    const ent = entRes.json() as { id: string };

    // Initial instance created with assignees
    const instRes = await h.call('GET', `/api/entities/${ent.id}/instances`, t.viewer);
    expect(instRes.statusCode).toBe(200);
    const instances = (
      instRes.json() as { items: { id: string; version: number; assignees: string[] }[] }
    ).items;
    expect(instances).toHaveLength(1);
    expect(instances[0]!.assignees.sort()).toEqual([t.ownerId, t.editorId].sort());

    // Complete -> spawns next occurrence
    const completeRes = await h.call(
      'POST',
      `/api/task-instances/${instances[0]!.id}/complete`,
      t.editor,
      { baseVersion: instances[0]!.version },
    );
    expect(completeRes.statusCode).toBe(200);
    const completed = completeRes.json() as { version: number; completedAt: string | null };
    expect(completed.completedAt).not.toBeNull();

    const afterComplete = (
      await h.call('GET', `/api/entities/${ent.id}/instances`, t.viewer)
    ).json() as { items: { dueDate: string | null }[] };
    expect(afterComplete.items).toHaveLength(2);

    // Undo completion
    const undoRes = await h.call('POST', `/api/task-instances/${instances[0]!.id}/undo`, t.editor, {
      baseVersion: completed.version,
    });
    expect(undoRes.statusCode).toBe(200);

    // Execution logs
    const logsRes = await h.call('GET', `/api/entities/${ent.id}/execution-logs`, t.viewer);
    expect(logsRes.statusCode).toBe(200);
    expect((logsRes.json() as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(2);

    // Time logs
    const tlCreate = await h.call('POST', `/api/entities/${ent.id}/time-logs`, t.editor, {
      instanceId: instances[0]!.id,
      startedAt: '2027-01-10T09:00:00.000Z',
      endedAt: '2027-01-10T09:30:00.000Z',
      note: 'Deep work',
    });
    expect(tlCreate.statusCode).toBe(201);
    const tl = tlCreate.json() as { id: string; durationSeconds: number };
    expect(tl.durationSeconds).toBe(1800);

    const tlDel = await h.call('DELETE', `/api/time-logs/${tl.id}`, t.editor);
    expect(tlDel.statusCode).toBe(204);
  });

  it('supports calendars, settings, calendar view, agenda, links, search, activity, and resolve', async () => {
    const t = await h.team('cal');

    const calsRes = await h.call('GET', `/api/spaces/${t.space}/calendars`, t.viewer);
    expect(calsRes.statusCode).toBe(200);
    const defaultCal = (calsRes.json() as { calendars: { id: string }[] }).calendars[0]!;

    // Upsert calendar user settings
    const setRes = await h.call('PATCH', `/api/calendars/${defaultCal.id}/settings`, t.editor, {
      isVisible: false,
      colorOverride: '#ef4444',
    });
    expect(setRes.statusCode).toBe(200);

    // Create event entity + linked entity
    const evRes = await h.call('POST', `/api/spaces/${t.space}/entities`, t.owner, {
      title: 'Team Sync',
      event: {
        calendarId: defaultCal.id,
        allDay: false,
        startLocal: '2027-01-10T14:00',
        endLocal: '2027-01-10T15:00',
        timezone: 'UTC',
      },
    });
    expect(evRes.statusCode).toBe(201);
    const ev = evRes.json() as { id: string };

    const noteRes = await h.call('POST', `/api/spaces/${t.space}/entities`, t.owner, {
      title: 'Sync Notes',
      paraRole: 'resource',
    });
    const note = noteRes.json() as { id: string };

    // Link
    const linkRes = await h.call('POST', '/api/links', t.editor, {
      sourceId: ev.id,
      targetId: note.id,
    });
    expect(linkRes.statusCode).toBe(201);

    // Calendar range view
    const calView = await h.call(
      'GET',
      `/api/spaces/${t.space}/calendar?from=2027-01-09&to=2027-01-12&tz=UTC`,
      t.viewer,
    );
    expect(calView.statusCode).toBe(200);
    expect(
      (calView.json() as { events: { entityId: string }[] }).events.map((e) => e.entityId),
    ).toContain(ev.id);

    // Agenda
    const agendaRes = await h.call('GET', `/api/spaces/${t.space}/agenda?tz=UTC`, t.viewer);
    expect(agendaRes.statusCode).toBe(200);
    expect((agendaRes.json() as { todayDate: string }).todayDate).toBe('2027-01-10');

    // Search
    const searchRes = await h.call('GET', `/api/search?q=Sync&spaceId=${t.space}`, t.viewer);
    expect(searchRes.statusCode).toBe(200);
    expect((searchRes.json() as { items: unknown[] }).items.length).toBeGreaterThanOrEqual(2);

    // Activity
    const actRes = await h.call('GET', `/api/spaces/${t.space}/activity`, t.viewer);
    expect(actRes.statusCode).toBe(200);
    expect((actRes.json() as { items: unknown[] }).items.length).toBeGreaterThan(0);

    // Resolve
    const resolveRes = await h.call('POST', '/api/items/resolve', t.viewer, {
      ids: [ev.id, note.id],
    });
    expect(resolveRes.statusCode).toBe(200);
    expect((resolveRes.json() as { items: unknown[] }).items).toHaveLength(2);
  });
});
