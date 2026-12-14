import { describe, expect, it } from 'vitest';
import { ChangeMessage, ChangeType, StreamMessage } from './index.js';

const id = '00000000-0000-4000-8000-000000000001';

describe('StreamMessage', () => {
  it('has 40 change types, project, folder and link included', () => {
    expect(ChangeType.options).toHaveLength(40);
    for (const op of ['created', 'updated', 'deleted']) {
      expect(ChangeType.options).toContain(`link.${op}`);
    }
    expect(ChangeType.options).toContain('space.restored');
    expect(ChangeType.options).toContain('invite.deleted');
    for (const kind of ['project', 'area', 'folder']) {
      for (const op of ['created', 'updated', 'deleted', 'restored']) {
        expect(ChangeType.options).toContain(`${kind}.${op}`);
      }
    }
  });

  it.each([
    { type: 'ready' },
    { type: 'resync' },
    { type: 'token_expired' },
    { type: 'access_revoked', spaceId: id },
    { type: 'task.updated', id, spaceId: id, version: 2 },
    { type: 'member.created', id, spaceId: id, version: null },
    { type: 'project.created', id, spaceId: id, version: 1 },
    { type: 'folder.deleted', id, spaceId: id, version: 3 },
    { type: 'area.restored', id, spaceId: id, version: 4 },
    { type: 'link.created', id, spaceId: id, version: null },
  ])('accepts %j', (msg) => {
    expect(StreamMessage.parse(msg)).toEqual(msg);
  });

  it.each([
    { type: 'task.moved', id, spaceId: id, version: 1 },
    { type: 'task.created', id, spaceId: id },
    { type: 'access_revoked' },
    { type: 'nope' },
  ])('rejects %j', (msg) => {
    expect(StreamMessage.safeParse(msg).success).toBe(false);
  });

  it('strips unknown keys from a change', () => {
    expect(
      ChangeMessage.parse({ type: 'area.created', id, spaceId: id, version: 1, x: 1 }),
    ).toEqual({
      type: 'area.created',
      id,
      spaceId: id,
      version: 1,
    });
  });
});
