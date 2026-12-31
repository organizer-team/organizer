import { describe, expect, it, vi } from 'vitest';
import { FakeProvider } from './fake-provider.ts';
import {
  createCollabSession,
  OFFLINE_AFTER_MS,
  REFRESH_TIMEOUT_MS,
  TOKEN_LEAD_MS,
  tokenExpiry,
  type CollabSessionOptions,
} from './session.ts';

const DOC = '00000000-0000-4000-8000-000000000001';

/** A JWT-shaped token with `exp` (seconds). */
function jwt(expSec: number): string {
  const b64 = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, '');
  return `${b64({ alg: 'none' })}.${b64({ exp: expSec })}.sig`;
}

function setup(over: Partial<CollabSessionOptions> = {}) {
  let provider!: FakeProvider;
  const timers: { fn: () => void; at: number; id: number }[] = [];
  let clock = 1_000_000;
  let id = 0;
  const online = { value: true };
  const session = createCollabSession({
    docId: DOC,
    url: 'ws://collab.test',
    getToken: () => Promise.resolve('t1'),
    refresh: vi.fn(() => Promise.resolve('t2')),
    createProvider: (c) => (provider = new FakeProvider(c)),
    now: () => clock,
    setTimer: (fn, ms) => {
      id += 1;
      timers.push({ fn, at: clock + ms, id });
      return id;
    },
    clearTimer: (h) => {
      const i = timers.findIndex((t) => t.id === h);
      if (i >= 0) timers.splice(i, 1);
    },
    isOnline: () => online.value,
    ...over,
  });
  const advance = (ms: number) => {
    clock += ms;
    for (const t of [...timers].sort((a, b) => a.at - b.at)) {
      if (t.at <= clock) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    }
  };
  return { session, provider, advance, online, timers, now: () => clock };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('collab session', () => {
  it('names the document document:<uuid>', () => {
    const { provider } = setup();
    expect(provider.config.name).toBe(`document:${DOC}`);
  });

  it('connection states: connecting → connected → reconnecting → offline after 30 s', async () => {
    const { session, provider, advance } = setup();
    expect(session.getState().status).toBe('connecting');
    await provider.open();
    expect(session.getState()).toEqual({
      status: 'connected',
      readOnly: false,
      synced: true,
      denied: false,
      signedOut: false,
      unsynced: 0,
    });
    provider.drop();
    expect(session.getState().status).toBe('reconnecting');
    advance(OFFLINE_AFTER_MS - 1);
    expect(session.getState().status).toBe('reconnecting');
    advance(1);
    expect(session.getState().status).toBe('offline');
    await provider.open();
    expect(session.getState().status).toBe('connected');
  });

  it('offline at once when the device has no network', async () => {
    const { session, provider, online } = setup();
    await provider.open();
    online.value = false;
    provider.drop();
    expect(session.getState().status).toBe('offline');
  });

  it('a viewer connection is read-only', async () => {
    const { session, provider } = setup();
    await provider.open('readonly');
    expect(session.getState().readOnly).toBe(true);
  });

  it('refreshes the token 60 s before exp and reconnects', async () => {
    const start = 1_000_000;
    const token = jwt((start + 10 * 60_000) / 1000);
    const refresh = vi.fn(() => Promise.resolve('fresh'));
    const { provider, advance } = setup({ getToken: () => Promise.resolve(token), refresh });
    await provider.open();
    expect(tokenExpiry(token)).toBe(start + 10 * 60_000);
    advance(10 * 60_000 - TOKEN_LEAD_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
    advance(1);
    await flush();
    expect(refresh).toHaveBeenCalledWith(token);
    expect(provider.disconnects).toBe(1);
    expect(provider.connects).toBe(1);
  });

  it('a token about to expire is refreshed before it is sent', async () => {
    const soon = jwt((1_000_000 + 30_000) / 1000);
    const refresh = vi.fn(() => Promise.resolve('fresh'));
    const { provider } = setup({ getToken: () => Promise.resolve(soon), refresh });
    await expect(provider.config.token()).resolves.toBe('fresh');
  });

  it('a token_expired close (4401) refreshes the token and keeps reconnecting', async () => {
    const refresh = vi.fn(() => Promise.resolve('fresh'));
    const { session, provider } = setup({ refresh });
    await provider.open();
    provider.close(4401, 'token_expired');
    expect(refresh).toHaveBeenCalled();
    expect(session.getState()).toMatchObject({ status: 'reconnecting', denied: false });
  });

  it('a token_expired rejection refreshes and reconnects', async () => {
    const refresh = vi.fn(() => Promise.resolve('fresh'));
    const { session, provider } = setup({ refresh });
    provider.reject('token_expired');
    await flush();
    expect(refresh).toHaveBeenCalled();
    expect(provider.connects).toBe(1);
    expect(session.getState().denied).toBe(false);
  });

  it('access revoked: the 4403 close, then the reconnect refused → denied, no more reconnects', async () => {
    const { session, provider } = setup();
    await provider.open();
    provider.close(4403, 'access_revoked');
    expect(session.getState().denied).toBe(false);
    provider.reject('forbidden');
    expect(session.getState()).toMatchObject({ denied: true, status: 'offline' });
    expect(provider.disconnects).toBe(1);
  });

  it('a downgrade: the 4403 close, then a read-only reconnect', async () => {
    const { session, provider } = setup();
    await provider.open();
    provider.close(4403, 'access_revoked');
    await provider.open('readonly');
    expect(session.getState()).toMatchObject({ denied: false, readOnly: true });
  });

  it('missing_token: signed out (the sign-in flow), not denied', async () => {
    const { session, provider } = setup();
    provider.reject('missing_token');
    expect(session.getState()).toMatchObject({ signedOut: true, denied: false, status: 'offline' });
    await flush();
    expect(provider.connects).toBe(0);
  });

  it('a connect-path refresh that never settles gives up after 15 s and sends the old token', async () => {
    const soon = jwt((1_000_000 + 30_000) / 1000);
    const refresh = vi.fn(() => new Promise<string | null>(() => undefined));
    const { provider, advance } = setup({ getToken: () => Promise.resolve(soon), refresh });
    let sent: string | null = null;
    void provider.config.token().then((t) => (sent = t));
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
    advance(REFRESH_TIMEOUT_MS - 1);
    await flush();
    expect(sent).toBeNull();
    advance(1);
    await flush();
    expect(sent).toBe(soon);
  });

  it('a refresh that never settles fails after 15 s and is retried with backoff', async () => {
    let calls = 0;
    const refresh = vi.fn(() => {
      calls += 1;
      return calls === 1 ? new Promise<string | null>(() => undefined) : Promise.resolve('fresh');
    });
    const { session, provider, advance } = setup({ refresh });
    provider.reject('token_expired');
    expect(refresh).toHaveBeenCalledTimes(1);
    advance(REFRESH_TIMEOUT_MS);
    await flush();
    expect(refresh).toHaveBeenCalledTimes(1);
    advance(1_000); // the first backoff step
    await flush();
    await flush();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(provider.connects).toBe(1);
    expect(session.getState().denied).toBe(false);
  });

  it('recheckAccess reconnects; a read-only scope makes the session read-only', async () => {
    const { session, provider } = setup();
    await provider.open();
    expect(session.getState().readOnly).toBe(false);
    session.recheckAccess();
    expect(provider.disconnects).toBe(1);
    expect(provider.connects).toBe(1);
    await provider.open('readonly');
    expect(session.getState().readOnly).toBe(true);
  });

  it('auth_unavailable keeps retrying', async () => {
    const { session, provider } = setup();
    provider.reject('auth_unavailable');
    expect(session.getState().denied).toBe(false);
  });

  it('stateless requests resolve with the reply', async () => {
    const { session, provider } = setup();
    await provider.open();
    const p = session.request({ type: 'checkpoint' });
    expect(provider.sent).toEqual([{ type: 'checkpoint' }]);
    provider.reply({ type: 'checkpoint_done', version: 4, created: true });
    await expect(p).resolves.toEqual({ type: 'checkpoint_done', version: 4, created: true });
  });

  it('a request without a reply times out', async () => {
    const { session, provider, advance } = setup();
    await provider.open();
    const p = session.request({ type: 'restore', version: 2 });
    advance(15_000);
    await expect(p).rejects.toThrow('timed out');
  });

  it('peers: other users once each, without me (my other tabs)', () => {
    const { session, provider } = setup();
    const seen: number[] = [];
    session.subscribe(() => seen.push(session.getPeers().length));
    session.setMe({ id: 'me', name: 'Me', avatarUrl: null, color: 'blue' });
    provider.addPeer(11, { id: 'u2', name: 'Sam' });
    provider.addPeer(12, { id: 'u2', name: 'Sam' });
    provider.addPeer(13, { id: 'me', name: 'Me' });
    expect(session.getPeers().map((p) => p.id)).toEqual(['u2']);
    expect(provider.awareness.getLocalState()).toMatchObject({ organizer: { id: 'me' } });
    provider.removePeer(11);
    provider.removePeer(12);
    expect(session.getPeers()).toEqual([]);
    expect(seen.length).toBeGreaterThan(0);
  });

  it('destroy tears the provider down', () => {
    const { session, provider } = setup();
    session.destroy();
    expect(provider.destroyed).toBe(true);
  });

  it('reconnects after token refresh even when connect() is a no-op until disconnected', async () => {
    const start = 1_000_000;
    const token = jwt((start + 5 * 60_000) / 1000);
    const refresh = vi.fn(() => Promise.resolve('fresh'));
    let provider!: FakeProvider;
    let status: 'connecting' | 'connected' | 'disconnected' = 'connecting';
    const { advance } = setup({
      getToken: () => Promise.resolve(token),
      refresh,
      createProvider: (c) => {
        provider = new FakeProvider({
          ...c,
          onStatus: (s) => {
            status = s.status;
            c.onStatus(s);
          },
        });
        const origConnect = provider.connect.bind(provider);
        provider.connect = () => {
          // Mirrors HocuspocusProviderWebsocket.connect(): returns early while still connected.
          if (status === 'connected') return;
          origConnect();
        };
        provider.disconnect = () => {
          provider.disconnects += 1;
          // Mirrors real WebSocket.close(): fires disconnected asynchronously after disconnect().
          queueMicrotask(() => {
            if (!provider.destroyed) provider.config.onStatus({ status: 'disconnected' });
          });
        };
        return provider;
      },
    });
    await provider.open();
    advance(5 * 60_000 - TOKEN_LEAD_MS);
    await flush();
    expect(refresh).toHaveBeenCalledWith(token);
    expect(provider.disconnects).toBe(1);
    expect(provider.connects).toBe(1);
  });

  it('recovers when the tab becomes visible again after going offline', async () => {
    const { session, provider, advance } = setup();
    await provider.open();
    provider.drop();
    advance(OFFLINE_AFTER_MS);
    expect(session.getState().status).toBe('offline');
    const prevConnects = provider.connects;
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(session.getState().status).toBe('reconnecting');
    expect(provider.connects).toBe(prevConnects + 1);
  });
});
