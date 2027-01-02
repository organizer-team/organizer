import { describe, expect, it } from 'vitest';
import { conflictingFields, requestedFields } from './conflict.js';
import { eventClearColumns, eventCreateColumns, eventPatchColumns } from './events.js';
import { REGISTRY_FIELD_COLUMNS, toRegistryEntity, type RegistryRow } from './registry.js';

const NOW = new Date('2027-01-02T12:00:00.000Z');
const SPACE_ID = '00000000-0000-4000-8000-000000000001';
const ENTITY_ID = '00000000-0000-4000-8000-000000000002';
const CAL_ID = '00000000-0000-4000-8000-000000000003';
const USER_ID = '00000000-0000-4000-8000-000000000004';

function baseRow(overrides: Partial<RegistryRow> = {}): RegistryRow {
  return {
    id: ENTITY_ID,
    space_id: SPACE_ID,
    parent_id: null,
    para_role: 'inbox',
    title: 'Sample',
    description: '',
    position: 'a0',
    column: 0,
    home_changed_at: NOW,
    activity_at: NOW,
    has_doc: false,
    content_yjs: null,
    content_text: null,
    content_updated_at: null,
    has_unversioned_changes: false,
    unversioned_contributor_ids: [],
    is_task: false,
    default_assignee_ids: [],
    repeat_rule: null,
    repeat_start: null,
    repeat_mode: 'by_schedule',
    calendar_id: null,
    all_day: false,
    start_local: null,
    end_local: null,
    start_date: null,
    end_date: null,
    timezone: null,
    rrule: null,
    exceptions: {},
    location: null,
    start_at: null,
    end_at: null,
    recurrence_end_at: null,
    project_status: null,
    deadline: null,
    version: 1,
    created_at: NOW,
    created_by: USER_ID,
    updated_at: NOW,
    updated_by: USER_ID,
    archived_at: null,
    archived_by: null,
    deleted_at: null,
    deleted_by: null,
    ...overrides,
  };
}

describe('registry helpers', () => {
  it('maps a plain inbox registry row', () => {
    const entity = toRegistryEntity(baseRow());
    expect(entity.id).toBe(ENTITY_ID);
    expect(entity.paraRole).toBe('inbox');
    expect(entity.isTask).toBe(false);
    expect(entity.task).toBeNull();
    expect(entity.event).toBeNull();
    expect(entity.project).toBeNull();
  });

  it('maps task, event, and project blocks when present', () => {
    const entity = toRegistryEntity(
      baseRow({
        para_role: 'project',
        project_status: 'active',
        deadline: '2027-02-01',
        is_task: true,
        default_assignee_ids: [USER_ID],
        repeat_rule: 'FREQ=WEEKLY;INTERVAL=1',
        repeat_start: '2027-01-01',
        repeat_mode: 'by_schedule',
        calendar_id: CAL_ID,
        all_day: false,
        start_local: '2027-01-02 10:00:00' as unknown as Date,
        end_local: '2027-01-02 11:00:00' as unknown as Date,
        timezone: 'UTC',
        start_at: new Date('2027-01-02T10:00:00.000Z'),
        end_at: new Date('2027-01-02T11:00:00.000Z'),
      }),
    );
    expect(entity.task?.defaultAssigneeIds).toEqual([USER_ID]);
    expect(entity.event?.calendarId).toBe(CAL_ID);
    expect(entity.event?.startLocal).toBe('2027-01-02T10:00');
    expect(entity.project).toEqual({ projectStatus: 'active', deadline: '2027-02-01' });
  });

  it('computes derived instants on eventCreateColumns and eventPatchColumns', () => {
    const cols = eventCreateColumns({
      calendarId: CAL_ID,
      allDay: false,
      startLocal: '2027-01-10T09:00',
      endLocal: '2027-01-10T10:30',
      timezone: 'UTC',
    });
    expect((cols.start_at as Date).toISOString()).toBe('2027-01-10T09:00:00.000Z');
    expect((cols.end_at as Date).toISOString()).toBe('2027-01-10T10:30:00.000Z');

    const cur = baseRow({
      calendar_id: CAL_ID,
      all_day: false,
      start_local: '2027-01-10 09:00:00' as unknown as Date,
      end_local: '2027-01-10 10:30:00' as unknown as Date,
      timezone: 'UTC',
    });
    const patched = eventPatchColumns(cur, { endLocal: '2027-01-10T11:00' });
    expect((patched.end_at as Date).toISOString()).toBe('2027-01-10T11:00:00.000Z');
    expect(eventClearColumns().calendar_id).toBeNull();
  });

  it('detects field-level conflicts', () => {
    const req = requestedFields({ baseVersion: 1, title: 'New', description: 'Desc' });
    expect(req).toEqual(['title', 'description']);
    expect(conflictingFields(req, ['description'], REGISTRY_FIELD_COLUMNS)).toEqual([
      'description',
    ]);
    expect(conflictingFields(req, ['position'], REGISTRY_FIELD_COLUMNS)).toEqual([]);
  });
});
