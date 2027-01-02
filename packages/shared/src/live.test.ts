import { describe, expect, it } from 'vitest';
import {
  ChangeMessage,
  ChangeType,
  LiveNotification,
  RegistryContentMessage,
  StreamMessage,
} from './live.js';

const UUID1 = '11111111-1111-4111-8111-111111111111';
const UUID2 = '22222222-2222-4222-8222-222222222222';

describe('live SSE schemas', () => {
  it('accepts all Stage 2 change types', () => {
    for (const type of [
      'registry.created',
      'registry.updated',
      'registry.deleted',
      'registry.restored',
      'registry.archived',
      'registry.unarchived',
      'calendar.created',
      'calendar.updated',
      'calendar.deleted',
      'task_status.created',
      'task_instance.updated',
      'link.created',
      'space.updated',
      'member.deleted',
      'invite.created',
    ]) {
      expect(ChangeType.safeParse(type).success).toBe(true);
    }
    expect(ChangeType.safeParse('task.created').success).toBe(false);
    expect(ChangeType.safeParse('calendar.archived').success).toBe(false);
  });

  it('parses ChangeMessage with version, null version, or omitted version', () => {
    expect(
      ChangeMessage.parse({ type: 'registry.updated', id: UUID1, spaceId: UUID2, version: 3 })
        .version,
    ).toBe(3);
    expect(
      ChangeMessage.parse({ type: 'link.created', id: UUID1, spaceId: UUID2, version: null })
        .version,
    ).toBeNull();
    expect(
      ChangeMessage.parse({ type: 'registry.deleted', id: UUID1, spaceId: UUID2 }).version,
    ).toBeUndefined();
  });

  it('parses RegistryContentMessage, LiveNotification, and StreamMessage', () => {
    const contentMsg = RegistryContentMessage.parse({
      type: 'registry.content',
      id: UUID1,
      spaceId: UUID2,
      contentUpdatedAt: '2026-12-20T10:00:00.000Z',
    });
    expect(LiveNotification.parse(contentMsg).type).toBe('registry.content');
    expect(StreamMessage.parse({ type: 'ready' }).type).toBe('ready');
    expect(StreamMessage.parse({ type: 'resync' }).type).toBe('resync');
    expect(StreamMessage.parse({ type: 'access_revoked', spaceId: UUID2 }).type).toBe(
      'access_revoked',
    );
    expect(StreamMessage.parse({ type: 'token_expired' }).type).toBe('token_expired');
  });
});
