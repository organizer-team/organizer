import { ConflictResponse } from '@organizer/shared';
import { generateKeyBetween } from 'fractional-indexing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ApiError, editConflict, mapDbError } from '../errors.js';
import { checkPosition, FIELD_COLUMNS } from '../routes/content.js';
import { conflictingFields, requestedFields } from './conflict.js';
import { sameValue } from './store.js';
import { decodeCursor, encodeCursor, toPage } from './cursor.js';
import { isValidPosition, positionAfter } from './position.js';

describe('position', () => {
  it.each(['a0', 'a1', 'a0V', 'Zz', 'b10', generateKeyBetween('a0', 'a1')])('accepts %j', (key) => {
    expect(isValidPosition(key)).toBe(true);
  });

  it.each(['', 'a', 'a00', '!', 'a0 ', 'ä0', 'a0-', 'x'.repeat(129)])('rejects %j', (key) => {
    expect(isValidPosition(key)).toBe(false);
  });

  it('appends after the last sibling, a0 first', () => {
    expect(positionAfter(null)).toBe('a0');
    expect(positionAfter('a0')).toBe('a1');
    expect(positionAfter('a0V') > 'a0V').toBe(true);
  });

  it('checkPosition: 400 invalid_position for a bad key, nothing for none', () => {
    expect(() => checkPosition(undefined)).not.toThrow();
    expect(() => checkPosition('a0')).not.toThrow();
    try {
      checkPosition('a00');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ApiError);
      expect([(err as ApiError).status, (err as ApiError).code]).toEqual([400, 'invalid_position']);
    }
  });
});

describe('cursor', () => {
  const Key = z.tuple([z.string(), z.uuid()]);
  const id = '3f1e7d0c-2b8a-4c1e-9f3a-1d2c3b4a5e6f';

  it('round-trips the sort key as opaque base64url JSON', () => {
    const c = encodeCursor(['a0', id]);
    expect(c).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(c, Key)).toEqual(['a0', id]);
  });

  it.each([
    ['not base64url', '@@@'],
    ['not JSON', Buffer.from('{oops').toString('base64url')],
    ['wrong shape', encodeCursor([1, 2])],
    ['wrong length', encodeCursor(['a0'])],
  ])('rejects %s with 400 invalid_request', (_, c) => {
    expect(() => decodeCursor(c, Key)).toThrowError(
      expect.objectContaining({ status: 400, code: 'invalid_request' }),
    );
  });

  it('toPage: next cursor only when there are more rows than the limit', () => {
    const rows = [1, 2, 3].map((n) => ({ n }));
    const full = toPage(
      rows,
      2,
      (r) => r.n,
      (r) => [r.n],
    );
    expect(full.items).toEqual([1, 2]);
    expect(decodeCursor(full.nextCursor!, z.tuple([z.number()]))).toEqual([2]);
    expect(
      toPage(
        rows,
        3,
        (r) => r.n,
        (r) => [r.n],
      ).nextCursor,
    ).toBeNull();
  });
});

describe('conflict check', () => {
  it('lists requested fields whose columns changed since the base version', () => {
    expect(conflictingFields(['title'], ['priority'], FIELD_COLUMNS.task)).toEqual([]);
    expect(
      conflictingFields(['title', 'dueDate'], ['title', 'due_date'], FIELD_COLUMNS.task),
    ).toEqual(['title', 'dueDate']);
    expect(conflictingFields(['assigneeId'], ['assignee_id'], FIELD_COLUMNS.task)).toEqual([
      'assigneeId',
    ]);
    // status writes completed_at too
    expect(conflictingFields(['status'], ['completed_at'], FIELD_COLUMNS.task)).toEqual(['status']);
    expect(
      conflictingFields(['startLocal', 'rrule'], ['start_local', 'rrule'], FIELD_COLUMNS.event),
    ).toEqual(['startLocal', 'rrule']);
    expect(conflictingFields(['timezone'], ['start_local'], FIELD_COLUMNS.event)).toEqual([]);
    // a delete and restore in between conflicts with nothing
    expect(conflictingFields(['title'], ['deleted_at'], FIELD_COLUMNS.document)).toEqual([]);
  });

  it('requestedFields ignores baseVersion and undefined values', () => {
    expect(
      requestedFields({ baseVersion: 1, title: 'x', dueDate: null, position: undefined }),
    ).toEqual(['title', 'dueDate']);
  });

  it('sameValue: JSON-equal values and equal instants', () => {
    expect(sameValue('a', 'a')).toBe(true);
    expect(sameValue([{ x: 1 }], [{ x: 1 }])).toBe(true);
    expect(sameValue(null, null)).toBe(true);
    expect(sameValue('2027-01-10T00:00:00Z', '2027-01-10T00:00:00.000Z')).toBe(true);
    expect(sameValue('a', 'b')).toBe(false);
    expect(sameValue(null, '2027-01-10T00:00:00Z')).toBe(false);
    expect(sameValue('2027', '2027-01-01T00:00:00Z')).toBe(false);
  });

  it('editConflict rejects an empty conflict list (the 409 body is validated)', () => {
    expect(() => editConflict({}, [])).toThrow();
  });

  it('409 body: error, current object and conflicting fields', () => {
    const err = editConflict({ id: 'x', version: 3 }, ['title']);
    expect([err.status, err.code]).toEqual([409, 'conflict']);
    const body = { ...err.extra, error: err.code };
    expect(ConflictResponse.parse(body)).toEqual({
      error: 'conflict',
      current: { id: 'x', version: 3 },
      conflictingFields: ['title'],
    });
  });

  it('maps the schema errors cycle and cross_space to 422', () => {
    const pg = (constraint: string) =>
      Object.assign(new Error('db'), { code: '23514', constraint });
    expect(mapDbError(pg('cycle'))).toMatchObject({ status: 422, code: 'cycle' });
    expect(mapDbError(pg('cross_space'))).toMatchObject({ status: 422, code: 'cross_space' });
  });
});
