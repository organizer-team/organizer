import { describe, expect, it, vi } from 'vitest';
import { createSingleRefresher, type LockManagerLike } from './refresher.ts';

/** A browser-wide exclusive lock shared by the simulated tabs (like navigator.locks). */
function fakeLocks(): LockManagerLike {
  const tails = new Map<string, Promise<unknown>>();
  return {
    request<T>(name: string, cb: () => Promise<T>): Promise<T> {
      const prev = tails.get(name) ?? Promise.resolve();
      const next = prev.then(cb, cb);
      tails.set(
        name,
        next.catch(() => undefined),
      );
      return next;
    },
  };
}

interface Session {
  access_token: string;
  expires_at: number;
}
const T0: Session = { access_token: 't0', expires_at: 1000 };

/** Two tabs sharing one storage (localStorage) and one lock manager; each grant adds `lifetime`. */
function browser(initial: Session | null, lifetime = 300) {
  const storage = { user: initial };
  const locks = fakeLocks();
  let n = 0;
  const grant = vi.fn(async (stored: Session): Promise<Session> => {
    await new Promise((r) => setTimeout(r, 5));
    const s = { access_token: `t${++n}`, expires_at: stored.expires_at + lifetime };
    storage.user = s;
    return s;
  });
  const tab = () =>
    createSingleRefresher<Session>({
      locks,
      readStored: async () => storage.user,
      refresh: grant,
    });
  return { storage, grant, tab };
}

describe('createSingleRefresher', () => {
  it.each([
    ['later', 300],
    ['the same', 0],
    ['an earlier', -100],
  ])('two tabs, same token, new one with %s expiry -> one refresh', async (_name, lifetime) => {
    const b = browser(T0, lifetime);
    const [a, c] = [b.tab(), b.tab()];
    const [ra, rc] = await Promise.all([a('t0'), c('t0')]);
    expect(b.grant).toHaveBeenCalledTimes(1);
    expect(ra).toEqual({ access_token: 't1', expires_at: 1000 + lifetime });
    expect(rc).toEqual(ra);
  });

  it('a token replaced long ago -> the stored session, no refresh', async () => {
    const b = browser({ access_token: 't1', expires_at: 1000 });
    expect(await b.tab()('t0')).toEqual({ access_token: 't1', expires_at: 1000 });
    expect(b.grant).not.toHaveBeenCalled();
  });

  it('an unknown stale token (null) always refreshes', async () => {
    const b = browser(T0);
    expect(await b.tab()(null)).toMatchObject({ access_token: 't1' });
  });

  it('concurrent calls in one tab share one attempt', async () => {
    const b = browser(T0);
    const a = b.tab();
    await Promise.all([a('t0'), a('t0'), a('t0')]);
    expect(b.grant).toHaveBeenCalledTimes(1);
  });

  it('a call that joined an attempt for an older token still gets a new one', async () => {
    const b = browser({ access_token: 't-now', expires_at: 1000 });
    const a = b.tab();
    const [old, now] = await Promise.all([a('t-old'), a('t-now')]);
    expect(old?.access_token).toBe('t-now');
    expect(now?.access_token).toBe('t1');
    expect(b.grant).toHaveBeenCalledTimes(1);
  });

  it('refreshes again once the stored token is the one the caller holds', async () => {
    const b = browser(T0);
    const a = b.tab();
    await a('t0');
    await a('t1');
    expect(b.grant).toHaveBeenCalledTimes(2);
  });

  it('signed out in another tab -> null, no refresh', async () => {
    const b = browser(null);
    expect(await b.tab()('t0')).toBeNull();
    expect(b.grant).not.toHaveBeenCalled();
  });

  it('a failed refresh rejects, and the lock is released for the next attempt', async () => {
    const b = browser(T0);
    b.grant.mockRejectedValueOnce(new Error('invalid_grant'));
    const a = b.tab();
    await expect(a('t0')).rejects.toThrow('invalid_grant');
    await expect(a('t0')).resolves.toMatchObject({ access_token: 't1' });
  });

  it('works without navigator.locks', async () => {
    const r = createSingleRefresher({
      locks: undefined,
      readStored: async () => ({ access_token: 'a' }),
      refresh: async () => ({ access_token: 'b' }),
    });
    expect(await r('a')).toEqual({ access_token: 'b' });
  });
});
