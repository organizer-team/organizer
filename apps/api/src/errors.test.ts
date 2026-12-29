import { describe, expect, it } from 'vitest';
import { withUserTx } from './db/with-user-tx.js';
import { ApiError, mapDbError, parentTrashed } from './errors.js';
import { fakeDb } from './test-utils/fake-db.js';

const pgError = (code: string, constraint?: string) =>
  Object.assign(new Error('db'), { code, ...(constraint ? { constraint } : {}) });

const mapped = (err: unknown) => {
  const e = mapDbError(err);
  return e && { status: e.status, code: e.code };
};

describe('mapDbError', () => {
  it.each([
    ['42501', undefined, 403, 'forbidden'],
    ['42501', 'email_not_verified', 403, 'email_not_verified'],
    ['42501', 'invite_email_mismatch', 403, 'invite_email_mismatch'],
    ['42501', 'account_deleted', 403, 'account_deleted'],
    ['P0002', 'invite_not_found', 404, 'invite_not_found'],
    ['22023', 'invite_revoked', 410, 'invite_revoked'],
    ['22023', 'invite_used', 410, 'invite_used'],
    ['22023', 'space_deleted', 410, 'space_deleted'],
    ['55000', 'invite_used', 409, 'invite_used'],
    ['55000', 'invite_revoked', 409, 'invite_revoked'],
    ['23514', 'last_owner', 422, 'last_owner'],
    ['23514', 'personal_space', 422, 'personal_space'],
    ['23514', 'cycle', 422, 'cycle'],
    ['23514', 'folder_too_deep', 422, 'folder_too_deep'],
    ['22023', 'invite_expired', 410, 'invite_expired'],
    ['23505', 'already_member', 409, 'already_member'],
    ['23505', 'space_members_pkey', 409, 'conflict'],
    ['23505', 'already_linked', 409, 'already_linked'],
    ['23505', 'item_links_pair_idx', 409, 'already_linked'],
    ['23505', 'project_areas_project_id_area_id_key', 409, 'already_linked'],
    ['23514', 'cross_space', 422, 'cross_space'],
    ['23514', 'not_a_member', 422, 'not_a_member'],
    ['23514', 'use_complete', 422, 'use_complete'],
    ['22023', 'not_a_routine', 400, 'invalid_request'],
    ['23514', 'link_folder_target', 422, 'invalid_request'],
    ['P0002', 'not_found', 404, 'not_found'],
    ['40P01', undefined, 409, 'conflict'],
    ['40001', undefined, 409, 'conflict'],
    ['55000', 'archived', 409, 'archived'],
    ['22023', 'base_version_ahead', 422, 'invalid_request'],
    ['22023', 'base_version_stale', 409, 'conflict'],
    ['55000', 'not_in_trash', 409, 'not_in_trash'],
    ['22023', 'name_mismatch', 422, 'name_mismatch'],
    ['22023', 'unknown_timezone', 400, 'invalid_request'],
    ['22023', 'event_fields', 400, 'invalid_request'],
    ['22023', 'search_text_too_short', 400, 'invalid_request'],
    ['22023', 'invalid_kind', 400, 'invalid_request'],
    ['22023', 'not_an_item', 400, 'invalid_request'],
    ['P0002', 'revision_not_found', 404, 'not_found'],
    ['23514', 'events_shape_check', 400, 'invalid_request'],
    ['23514', 'events_rrule_check', 400, 'invalid_request'],
    ['23514', 'events_exceptions_check', 400, 'invalid_request'],
    ['23514', 'events_description_check', 400, 'invalid_request'],
    ['23514', 'events_rrule_until_check', 400, 'invalid_request'],
    ['23514', 'tasks_rrule_until_check', 400, 'invalid_request'],
  ])('%s / %s -> %i %s', (code, constraint, status, apiCode) => {
    expect(mapped(pgError(code, constraint))).toEqual({ status, code: apiCode });
  });

  it('invite_invalid is gone (not mapped)', () => {
    expect(mapDbError(pgError('22023', 'invite_invalid'))).toBeNull();
  });

  it('invite_email_mismatch carries only the masked email from the DETAIL', () => {
    const e = mapDbError(
      Object.assign(pgError('42501', 'invite_email_mismatch'), { detail: 's***@gmail.com' }),
    );
    expect([e?.status, e?.code, e?.extra]).toEqual([
      403,
      'invite_email_mismatch',
      { maskedEmail: 's***@gmail.com' },
    ]);
  });

  it('sole_owner carries the blocking spaces from the DETAIL (null, a 500, if it does not parse)', () => {
    const id = '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d';
    const e = mapDbError(
      Object.assign(pgError('55000', 'sole_owner'), {
        detail: JSON.stringify([{ id, name: 'Team' }]),
      }),
    );
    expect([e?.status, e?.code, e?.extra]).toEqual([
      409,
      'sole_owner',
      { spaces: [{ id, name: 'Team' }] },
    ]);
    const bare = mapDbError(Object.assign(pgError('55000', 'sole_owner'), { detail: 'x' }));
    expect(bare).toBeNull();
    expect(mapDbError(Object.assign(pgError('55000', 'sole_owner'), { detail: '[]' }))).toBeNull();
  });

  it('already_member carries spaceId and spaceName from the DETAIL (none if it does not parse)', () => {
    const id = '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d';
    const e = mapDbError(
      Object.assign(pgError('23505', 'already_member'), {
        detail: JSON.stringify({ spaceId: id, spaceName: 'Team' }),
      }),
    );
    expect([e?.status, e?.code, e?.extra]).toEqual([
      409,
      'already_member',
      { spaceId: id, spaceName: 'Team' },
    ]);
    const bare = mapDbError(Object.assign(pgError('23505', 'already_member'), { detail: '{x' }));
    expect([bare?.status, bare?.code, bare?.extra]).toEqual([409, 'already_member', {}]);
  });

  it('parent_trashed names the topmost trashed folder when there is one', () => {
    const id = '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d';
    const e = parentTrashed({ id, title: 'Projects' });
    expect([e.status, e.code, e.extra]).toEqual([
      409,
      'parent_trashed',
      { folderId: id, folderTitle: 'Projects' },
    ]);
    expect(parentTrashed().extra).toEqual({});
  });

  it('returns null (500 internal_error) for unknown pg errors and non-pg errors', () => {
    expect(mapDbError(pgError('23514', 'areas_title_check'))).toBeNull();
    expect(mapDbError(pgError('22023'))).toBeNull();
    expect(mapDbError(pgError('P0002'))).toBeNull();
    expect(mapDbError(pgError('55000'))).toBeNull();
    expect(mapDbError(pgError('57014'))).toBeNull();
    expect(mapDbError(new Error('boom'))).toBeNull();
    expect(mapDbError(null)).toBeNull();
    expect(mapDbError('x')).toBeNull();
  });

  it('maps a deferred last_owner error raised at COMMIT inside withUserTx', async () => {
    const db = fakeDb({ commitError: pgError('23514', 'last_owner') });
    const err = await withUserTx(
      db,
      '0b7e7f3e-8c1a-4a57-9d6e-2f0c6a1b2c3d',
      async () => 'ok',
    ).catch((e: unknown) => e);
    const api = mapDbError(err);
    expect(api).toBeInstanceOf(ApiError);
    expect(api).toMatchObject({ status: 422, code: 'last_owner' });
    await db.destroy();
  });
});
