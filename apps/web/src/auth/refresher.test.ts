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
  expiresAt: number;
  token: string;
}

/** Two tabs sharing one storage (localStorage) and one lock manager. */
function browser(initial: Session | null) {
  const storage = { user: initial };
  const locks = fakeLocks();
  let n = 0;
  const grant = vi.fn(async (): Promise<Session> => {
    await new Promise((r) => setTimeout(r, 5));
    const s = { expiresAt: (storage.user?.expiresAt ?? 0) + 300, token: `t${++n}` };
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
  it('two tabs refreshing the same token -> one refresh; both get the new session', async () => {
    const b = browser({ expiresAt: 1000, token: 't0' });
    const [a, c] = [b.tab(), b.tab()];
    const [ra, rc] = await Promise.all([a(1000), c(1000)]);
    expect(b.grant).toHaveBeenCalledTimes(1);
    expect(ra).toEqual({ expiresAt: 1300, token: 't1' });
    expect(rc).toEqual(ra);
  });

  it('concurrent calls in one tab share one attempt', async () => {
    const b = browser({ expiresAt: 1000, token: 't0' });
    const a = b.tab();
    await Promise.all([a(1000), a(1000), a(1000)]);
    expect(b.grant).toHaveBeenCalledTimes(1);
  });

  it('refreshes again once the stored token is the one the caller holds', async () => {
    const b = browser({ expiresAt: 1000, token: 't0' });
    const a = b.tab();
    await a(1000);
    await a(1300);
    expect(b.grant).toHaveBeenCalledTimes(2);
  });

  it('signed out in another tab -> null, no refresh', async () => {
    const b = browser(null);
    expect(await b.tab()(1000)).toBeNull();
    expect(b.grant).not.toHaveBeenCalled();
  });

  it('a failed refresh rejects, and the lock is released for the next attempt', async () => {
    const b = browser({ expiresAt: 1000, token: 't0' });
    b.grant.mockRejectedValueOnce(new Error('invalid_grant'));
    const a = b.tab();
    await expect(a(1000)).rejects.toThrow('invalid_grant');
    await expect(a(1000)).resolves.toMatchObject({ token: 't1' });
  });

  it('works without navigator.locks', async () => {
    const grant = vi.fn(async () => ({ expiresAt: 2 }));
    const r = createSingleRefresher({
      locks: undefined,
      readStored: async () => ({ expiresAt: 1 }),
      refresh: grant,
    });
    expect(await r(1)).toEqual({ expiresAt: 2 });
  });
});
