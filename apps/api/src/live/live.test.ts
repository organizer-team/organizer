import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../errors.js';
import {
  clearStreamTimers,
  DEFAULT_MAX_STREAM_MS,
  MAX_TIMEOUT_MS,
  startStreamTimers,
} from '../routes/stream.js';
import { LiveRegistry } from './registry.js';
import { formatComment, formatMessage } from './sse.js';

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const T1 = '00000000-0000-4000-8000-0000000000a1';
const U1 = '00000000-0000-4000-8000-0000000000b1';
const U2 = '00000000-0000-4000-8000-0000000000b2';

describe('SSE formatting', () => {
  it('formats a message as one data line and a blank line', () => {
    expect(formatMessage({ type: 'ready' })).toBe('data: {"type":"ready"}\n\n');
    const text = formatMessage({ type: 'registry.updated', id: T1, spaceId: S1, version: 2 });
    expect(text.split('\n')).toEqual([
      `data: ${JSON.stringify({ type: 'registry.updated', id: T1, spaceId: S1, version: 2 })}`,
      '',
      '',
    ]);
  });

  it('formats a comment', () => {
    expect(formatComment('ping')).toBe(': ping\n\n');
    expect(formatComment('a\nb')).toBe(': a b\n\n');
  });
});

type Role = 'owner' | 'editor' | 'viewer';
type Db = Record<string, Record<string, Role>>;

function setup(db: Db = {}, maxPerUser?: number) {
  const loadSpaces = vi.fn(async (userId: string) =>
    Object.entries(db[userId] ?? {}).map(([id, role]) => ({ id, role })),
  );
  const registry = new LiveRegistry({ loadSpaces, maxPerUser });
  const open = (userId: string, spaces: Record<string, Role> = {}) => {
    const sent: unknown[] = [];
    const end = vi.fn();
    const sub = registry.add(userId, { send: (m) => sent.push(m), end });
    sub.spaces = new Map(Object.entries(spaces));
    return { sub, sent, end };
  };
  return { registry, loadSpaces, open };
}

const task = (spaceId: string, version = 1) =>
  ({ type: 'registry.updated', id: T1, spaceId, version }) as const;

describe('LiveRegistry', () => {
  it('adds and removes streams; the sixth stream of a user is 429 too_many_streams', () => {
    const { registry, open } = setup();
    const subs = Array.from({ length: 5 }, () => open(U1));
    expect(registry.count(U1)).toBe(5);
    let err: unknown;
    try {
      open(U1);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 429, code: 'too_many_streams' });
    expect(() => open(U2)).not.toThrow(); // per user
    registry.remove(subs[0]!.sub);
    expect(registry.count(U1)).toBe(4);
    expect(() => open(U1)).not.toThrow();
  });

  it('forwards project, area and folder changes without a warning (PARA kinds)', async () => {
    const warn = vi.fn();
    const registry = new LiveRegistry({ loadSpaces: async () => [], log: { warn } });
    const sent: unknown[] = [];
    const sub = registry.add(U1, { send: (m) => sent.push(m), end: vi.fn() });
    sub.spaces = new Map([[S1, 'viewer']]);
    const msgs = [
      { type: 'registry.created', id: T1, spaceId: S1, version: 1 },
      { type: 'calendar.updated', id: T1, spaceId: S1, version: null },
      { type: 'task_status.deleted', id: T1, spaceId: S1, version: null },
      { type: 'task_instance.updated', id: T1, spaceId: S1, version: 2 },
    ];
    for (const m of msgs) await registry.notify(JSON.stringify(m));
    expect(sent).toEqual(msgs);
    expect(warn).not.toHaveBeenCalled();
  });

  it('forwards link changes (version null) to the members of the space only', async () => {
    const warn = vi.fn();
    const registry = new LiveRegistry({ loadSpaces: async () => [], log: { warn } });
    const sent: unknown[] = [];
    const other: unknown[] = [];
    registry.add(U1, { send: (m) => sent.push(m), end: vi.fn() }).spaces = new Map([
      [S1, 'viewer'],
    ]);
    registry.add(U2, { send: (m) => other.push(m), end: vi.fn() }).spaces = new Map([
      [S2, 'owner'],
    ]);
    const msgs = ['created', 'updated', 'deleted'].map((op) => ({
      type: `link.${op}`,
      id: T1,
      spaceId: S1,
      version: null,
    }));
    for (const m of msgs) await registry.notify(JSON.stringify(m));
    expect(sent).toEqual(msgs);
    expect(other).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('delivers a change only to streams holding its space', async () => {
    const { registry, open } = setup();
    const a = open(U1, { [S1]: 'viewer' });
    const b = open(U2, { [S2]: 'owner' });
    const msg = { type: 'registry.created', id: T1, spaceId: S1, version: 1 } as const;
    await registry.notify(JSON.stringify(msg));
    expect(a.sent).toEqual([msg]);
    expect(b.sent).toEqual([]);
  });

  it('delivers registry.content to every member of its space (viewers too), not to others', async () => {
    const { registry, open } = setup();
    const a = open(U1, { [S1]: 'viewer' });
    const b = open(U2, { [S2]: 'owner' });
    const msg = {
      type: 'registry.content',
      id: T1,
      spaceId: S1,
      contentUpdatedAt: '2026-12-11T10:00:00.000Z',
    } as const;
    await registry.notify(JSON.stringify(msg));
    expect(a.sent).toEqual([msg]);
    expect(b.sent).toEqual([]);
  });

  it('drops an invalid payload', async () => {
    const { registry, open } = setup();
    const a = open(U1, { [S1]: 'owner' });
    await registry.notify('{"type":"bogus"}');
    await registry.notify('not json');
    await registry.notify(JSON.stringify({ type: 'registry.content', id: T1, spaceId: S1 }));
    expect(a.sent).toEqual([]);
  });

  it('attach replaces the set with the loaded one', async () => {
    const { registry, open } = setup({ [U1]: { [S2]: 'editor' } });
    const a = open(U1, { [S1]: 'owner' });
    await registry.attach(a.sub);
    expect([...a.sub.spaces]).toEqual([[S2, 'editor']]);
  });

  it('the initial load is queued: a revocation routed during the load is not undone', async () => {
    const db: Db = { [U1]: { [S1]: 'editor' } };
    const { registry, open, loadSpaces } = setup(db);
    // a slow first task keeps the queue busy while the stream attaches
    let release: (() => void) | undefined;
    loadSpaces.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r([]);
        }),
    );
    const other = open(U2);
    const blocking = registry.attach(other.sub);
    const a = open(U1);
    const removed = registry.dispatch({
      type: 'member.deleted',
      id: U1,
      spaceId: S1,
      version: null,
    });
    // the member row is gone at commit, before the notification is routed
    delete db[U1]![S1];
    const attached = registry.attach(a.sub);
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release!();
    await Promise.all([blocking, removed, attached]);
    await registry.dispatch(task(S1));
    expect(a.sub.spaces.has(S1)).toBe(false);
    expect(a.sent).toEqual([]);
  });

  it('a deferred load that started before the revocation is replaced, never merged', async () => {
    const db: Db = { [U1]: { [S1]: 'editor' } };
    const { registry, open, loadSpaces } = setup(db);
    const a = open(U1);
    let release: (() => void) | undefined;
    loadSpaces.mockImplementationOnce(
      () =>
        new Promise((r) => {
          release = () => r([]); // the database after the member was removed
        }),
    );
    const attached = registry.attach(a.sub);
    const removed = registry.dispatch({
      type: 'member.deleted',
      id: U1,
      spaceId: S1,
      version: null,
    });
    delete db[U1]![S1];
    await vi.waitFor(() => expect(release).toBeTypeOf('function'));
    release!();
    await Promise.all([attached, removed]);
    await registry.dispatch(task(S1));
    expect(a.sent).toEqual([]);
    // a later reload (member.created elsewhere) does not resurrect it
    db[U1]![S2] = 'viewer';
    await registry.dispatch({ type: 'member.created', id: U1, spaceId: S2, version: null });
    expect([...a.sub.spaces.keys()]).toEqual([S2]);
    await registry.dispatch(task(S1, 2));
    expect(a.sent).toEqual([{ type: 'member.created', id: U1, spaceId: S2, version: null }]);
  });

  it('member.deleted of the user: access_revoked and the space is dropped; others get the event', async () => {
    const { registry, open } = setup();
    const a1 = open(U1, { [S1]: 'editor', [S2]: 'owner' });
    const a2 = open(U1, { [S1]: 'editor' });
    const b = open(U2, { [S1]: 'owner' });
    const removed = { type: 'member.deleted', id: U1, spaceId: S1, version: null } as const;
    await registry.dispatch(removed);
    expect(a1.sent).toEqual([{ type: 'access_revoked', spaceId: S1 }]);
    expect(a2.sent).toEqual([{ type: 'access_revoked', spaceId: S1 }]);
    expect(b.sent).toEqual([removed]);
    expect([...a1.sub.spaces.keys()]).toEqual([S2]);
    await registry.dispatch(task(S1, 2));
    expect(a1.sent).toHaveLength(1);
  });

  it('space.deleted: access_revoked to every stream holding the space', async () => {
    const { registry, open } = setup();
    const a = open(U1, { [S1]: 'owner' });
    const b = open(U2, { [S1]: 'viewer', [S2]: 'owner' });
    const c = open(U2, { [S2]: 'owner' });
    await registry.dispatch({ type: 'space.deleted', id: S1, spaceId: S1, version: 3 });
    expect(a.sent).toEqual([{ type: 'access_revoked', spaceId: S1 }]);
    expect(b.sent).toEqual([{ type: 'access_revoked', spaceId: S1 }]);
    expect(c.sent).toEqual([]);
    expect(a.sub.spaces.size).toBe(0);
  });

  it('member.created for the user reloads the set and forwards the event', async () => {
    const db: Db = { [U1]: {} };
    const { registry, open, loadSpaces } = setup(db);
    const a = open(U1);
    db[U1] = { [S1]: 'editor' };
    const added = { type: 'member.created', id: U1, spaceId: S1, version: null } as const;
    await registry.dispatch(added);
    expect(loadSpaces).toHaveBeenCalledWith(U1);
    expect(a.sent).toEqual([added]);
    const change = { type: 'registry.created', id: T1, spaceId: S1, version: 1 } as const;
    await registry.dispatch(change);
    expect(a.sent).toEqual([added, change]);
  });

  it('invite events go to owners only; member.updated reloads the role', async () => {
    const db: Db = { [U1]: { [S1]: 'editor' }, [U2]: { [S1]: 'owner' } };
    const { registry, open } = setup(db);
    const a = open(U1, { [S1]: 'editor' });
    const b = open(U2, { [S1]: 'owner' });
    const inv = { type: 'invite.created', id: T1, spaceId: S1, version: null } as const;
    await registry.dispatch(inv);
    expect(a.sent).toEqual([]);
    expect(b.sent).toEqual([inv]);
    db[U1] = { [S1]: 'owner' };
    const promoted = { type: 'member.updated', id: U1, spaceId: S1, version: null } as const;
    await registry.dispatch(promoted);
    expect(a.sub.spaces.get(S1)).toBe('owner');
    await registry.dispatch(inv);
    expect(a.sent).toEqual([promoted, inv]);
  });

  it("a failed reload ends that user's streams (resync first) and still forwards to the others", async () => {
    const { registry, open, loadSpaces } = setup();
    const a = open(U1, { [S1]: 'editor' });
    const b = open(U2, { [S1]: 'owner' });
    loadSpaces.mockRejectedValueOnce(new Error('db down'));
    const msg = { type: 'member.updated', id: U1, spaceId: S1, version: null } as const;
    await registry.dispatch(msg);
    expect(a.sent).toEqual([{ type: 'resync' }]);
    expect(a.end).toHaveBeenCalled();
    expect(registry.count(U1)).toBe(0);
    expect(b.sent).toEqual([msg]);
  });

  it('space.restored reloads every connected user and forwards to members', async () => {
    const { registry, open } = setup({ [U1]: { [S1]: 'owner' }, [U2]: {} });
    const a = open(U1);
    const b = open(U2);
    const restored = { type: 'space.restored', id: S1, spaceId: S1, version: 4 } as const;
    await registry.dispatch(restored);
    expect(a.sent).toEqual([restored]);
    expect(b.sent).toEqual([]);
  });

  it('resync reloads every set (revoking lost spaces) before sending resync', async () => {
    const { registry, open } = setup({ [U1]: { [S2]: 'viewer' }, [U2]: {} });
    const a = open(U1, { [S1]: 'editor' });
    const b = open(U2);
    await registry.resync();
    expect(a.sent).toEqual([{ type: 'access_revoked', spaceId: S1 }, { type: 'resync' }]);
    expect([...a.sub.spaces.keys()]).toEqual([S2]);
    expect(b.sent).toEqual([{ type: 'resync' }]);
  });

  it('closeAll ends every stream and ignores later changes', async () => {
    const { registry, open } = setup();
    const a = open(U1, { [S1]: 'owner' });
    const b = open(U2);
    registry.closeAll();
    expect(a.end).toHaveBeenCalled();
    expect(b.end).toHaveBeenCalled();
    expect(registry.count()).toBe(0);
    await registry.dispatch(task(S1));
    expect(a.sent).toEqual([]);
  });
});

describe('stream timers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pings every heartbeat interval until cleared', () => {
    vi.useFakeTimers();
    const ping = vi.fn();
    const t = startStreamTimers({ heartbeatMs: 25_000, expSec: null, ping, expire: vi.fn() });
    // (the 1 h lifetime cap is far beyond this test)
    vi.advanceTimersByTime(24_999);
    expect(ping).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ping).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(50_000);
    expect(ping).toHaveBeenCalledTimes(3);
    clearStreamTimers(t);
    vi.advanceTimersByTime(100_000);
    expect(ping).toHaveBeenCalledTimes(3);
  });

  it('expires at the token exp', () => {
    vi.useFakeTimers();
    const expire = vi.fn();
    const now = 1_000_000_000_000;
    startStreamTimers({
      heartbeatMs: 25_000,
      expSec: now / 1000 + 60,
      now: () => now,
      ping: vi.fn(),
      expire,
    });
    vi.advanceTimersByTime(59_999);
    expect(expire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expire).toHaveBeenCalledTimes(1);
  });

  it('without exp the stream ends after maxStreamMs (default 1 h)', () => {
    vi.useFakeTimers();
    const expire = vi.fn();
    startStreamTimers({ heartbeatMs: 25_000, expSec: null, ping: vi.fn(), expire });
    vi.advanceTimersByTime(DEFAULT_MAX_STREAM_MS - 1);
    expect(expire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(expire).toHaveBeenCalledTimes(1);
    const short = vi.fn();
    startStreamTimers({
      heartbeatMs: 25_000,
      expSec: null,
      maxStreamMs: 500,
      ping: vi.fn(),
      expire: short,
    });
    vi.advanceTimersByTime(500);
    expect(short).toHaveBeenCalledTimes(1);
  });

  it('expires at once for a past exp and caps far exp at 2^31-1 ms', () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(globalThis, 'setTimeout');
    const now = 1_000_000_000_000;
    const expire = vi.fn();
    startStreamTimers({
      heartbeatMs: 1000,
      expSec: now / 1000 - 5,
      now: () => now,
      ping: vi.fn(),
      expire,
    });
    vi.advanceTimersByTime(0);
    expect(expire).toHaveBeenCalledTimes(1);
    const t = startStreamTimers({
      heartbeatMs: 1000,
      expSec: now / 1000 + 10 ** 9,
      now: () => now,
      ping: vi.fn(),
      expire: vi.fn(),
    });
    expect(spy).toHaveBeenLastCalledWith(expect.any(Function), MAX_TIMEOUT_MS);
    clearStreamTimers(t);
  });
});
