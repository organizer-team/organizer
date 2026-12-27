import { act, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LockManagerLike } from './refresher.ts';
import { SESSION_CHANNEL } from './session-channel.ts';

/**
 * The real wiring of oidc.tsx in simulated tabs: every tab is its own instance of the module (own
 * UserManager, own state) over the shared localStorage and the runtime's BroadcastChannel; only the
 * network is fake. jsdom raises no `storage` event for writes of the same window, so here nothing but
 * the channel keeps the tabs in step (the fallback tests dispatch the event themselves).
 */
const b64 = (v: unknown) => btoa(JSON.stringify(v)).replace(/=+$/, '');
const nowSec = () => Math.floor(Date.now() / 1000);

let expiresIn = 3600;
let discoveryFails = false;
let refreshes: string[] = [];
/** When set, the token endpoint waits for it and then answers 400 invalid_grant. */
let refreshRejectAfter: Promise<void> | null = null;
/** When set, the token endpoint waits for it and then answers with fresh tokens. */
let refreshAnswerAfter: Promise<void> | null = null;
/** Every network call: `discovery`, `token:<grant_type>`, `revoke`. */
let calls: string[] = [];
/** The tokens revoked (form `token`) and their `token_type_hint`. */
let revoked: string[] = [];
/** The revocation endpoint's answer: a status, or 'network' (fetch rejects). */
let revokeAnswer: number | 'network' = 200;
/** The scope the token endpoint grants. */
let grantedScope = 'openid profile email offline_access';

function userString(n: number, iat: number, extra: object = {}) {
  const claims = { iss: 'x', sub: 'sub-1', aud: 'organizer', iat, exp: iat + 3600 };
  return JSON.stringify({
    id_token: `${b64({ alg: 'RS256' })}.${b64(claims)}.c2ln`,
    access_token: `access-${n}`,
    refresh_token: `refresh-${n}`,
    token_type: 'Bearer',
    scope: grantedScope,
    profile: claims,
    expires_at: nowSec() + 3600,
    ...extra,
  });
}

async function fakeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  if (url.endsWith('/.well-known/openid-configuration')) {
    calls.push('discovery');
    if (discoveryFails) throw new TypeError('Failed to fetch');
    return json({
      issuer: 'x',
      token_endpoint: 'https://kc.test/token',
      revocation_endpoint: 'https://kc.test/revoke',
    });
  }
  const form = new URLSearchParams(String(init?.body));
  if (url.endsWith('/protocol/openid-connect/revoke') || url === 'https://kc.test/revoke') {
    calls.push('revoke');
    if (revokeAnswer === 'network') throw new TypeError('Failed to fetch');
    revoked.push(`${form.get('token')}:${form.get('token_type_hint')}:${form.get('client_id')}`);
    return new Response(null, { status: revokeAnswer });
  }
  calls.push(`token:${form.get('grant_type')}`);
  refreshes.push(new URLSearchParams(String(init?.body)).get('refresh_token') ?? '');
  if (refreshRejectAfter) {
    await refreshRejectAfter;
    return new Response(JSON.stringify({ error: 'invalid_grant' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  const n = refreshes.length;
  if (refreshAnswerAfter) await refreshAnswerAfter;
  const u = JSON.parse(userString(n, nowSec() + n)) as Record<string, unknown>;
  return json({ ...u, profile: undefined, expires_at: undefined, expires_in: expiresIn });
}

function fakeLocks(): LockManagerLike {
  let tail: Promise<unknown> = Promise.resolve();
  return {
    request(_name, cb) {
      const next = tail.then(cb, cb);
      tail = next.catch(() => undefined);
      return next;
    },
  };
}

async function openTab(name: string) {
  vi.resetModules();
  const oidc = await import('./oidc.tsx');
  const { useSession } = await import('./session.tsx');
  let session!: ReturnType<typeof useSession>;
  function Show() {
    session = useSession();
    return <p data-testid={name}>{session.signedIn ? 'in' : 'out'}</p>;
  }
  const loads = vi.fn();
  oidc.userManager.events.addUserLoaded((u) => loads(u.access_token));
  const view = render(
    <StrictMode>
      <oidc.OidcSessionProvider>
        <Show />
      </oidc.OidcSessionProvider>
    </StrictMode>,
  );
  await act(() => new Promise((r) => setTimeout(r, 0)));
  return {
    oidc,
    loads,
    view,
    session: () => session,
    state: () => screen.getByTestId(name).textContent,
  };
}

/** Lets channel messages arrive. */
const deliver = () => act(() => new Promise((r) => setTimeout(r, 50)));
const T1_IAT = nowSec() - 100;
let key: string;
const seed = async () => {
  key = (await import('./oidc.tsx')).USER_STORE_KEY;
  localStorage.setItem(key, userString(0, T1_IAT));
};

beforeEach(async () => {
  expiresIn = 3600;
  discoveryFails = false;
  refreshes = [];
  refreshRejectAfter = null;
  refreshAnswerAfter = null;
  calls = [];
  revoked = [];
  revokeAnswer = 200;
  grantedScope = 'openid profile email offline_access';
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  Object.defineProperty(navigator, 'locks', { value: fakeLocks(), configurable: true });
  await seed();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as { locks?: unknown }).locks;
});

describe('two tabs', () => {
  it('sign-out in one signs out the other, even when the redirect fails', async () => {
    const [a, b] = [await openTab('a'), await openTab('b')];
    expect([a.state(), b.state()]).toEqual(['in', 'in']);
    const redirect = vi.spyOn(a.oidc.userManager, 'signoutRedirect');
    const idToken = (JSON.parse(localStorage.getItem(key)!) as { id_token: string }).id_token;
    discoveryFails = true;
    await act(async () => {
      await expect(a.session().signOut()).rejects.toThrow();
    });
    await deliver();
    expect([a.state(), b.state()]).toEqual(['out', 'out']);
    expect(localStorage.getItem(key)).toBeNull();
    expect(redirect).toHaveBeenCalledWith({ id_token_hint: idToken });
  });

  it('signed_out is applied even while localStorage still shows the old user', async () => {
    const b = await openTab('b');
    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage({ type: 'signed_out' });
    await deliver();
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(b.state()).toBe('out');
    expect(await b.oidc.getAccessToken()).toBeNull();
    // a late `refreshed` does not sign the tab in again
    other.postMessage({ type: 'refreshed', user: userString(9, nowSec()) });
    await deliver();
    expect(b.state()).toBe('out');
    other.close();
  });

  it('a refresh is applied in the other tab: one grant, no echo', async () => {
    const [a, b] = [await openTab('a'), await openTab('b')];
    const spy = new BroadcastChannel(SESSION_CHANNEL);
    const messages: unknown[] = [];
    spy.onmessage = (e: MessageEvent<{ type: string }>) => messages.push(e.data.type);
    await act(() => a.oidc.refreshAccessToken('access-0'));
    await deliver();
    expect(b.loads.mock.calls).toEqual([['access-1']]);
    // a 401 for the old token arrives late in the other tab
    let token: string | null = null;
    await act(async () => {
      token = await b.oidc.refreshAccessToken('access-0');
    });
    await deliver();
    expect(token).toBe('access-1');
    expect(refreshes).toEqual(['refresh-0']);
    expect(messages).toEqual(['refreshed']);
    spy.close();
  });

  it('both refresh at once -> one grant', async () => {
    const [a, b] = [await openTab('a'), await openTab('b')];
    const tokens = await act(() =>
      Promise.all([a.oidc.refreshAccessToken('access-0'), b.oidc.refreshAccessToken('access-0')]),
    );
    expect(tokens).toEqual(['access-1', 'access-1']);
    expect(refreshes).toEqual(['refresh-0']);
    expect(b.loads).toHaveBeenCalledWith('access-1');
  });

  it('a lagging localStorage never brings back a rotated refresh token', async () => {
    const [a, b] = [await openTab('a'), await openTab('b')];
    const old = localStorage.getItem(key)!;
    await act(() => a.oidc.refreshAccessToken('access-0'));
    await deliver();
    localStorage.setItem(key, old); // what a lagging view of tab b would still show
    expect(await b.oidc.getAccessToken()).toBe('access-1');
    await act(() => b.oidc.refreshAccessToken('access-1'));
    expect(refreshes).toEqual(['refresh-0', 'refresh-1']);
    expect(await b.oidc.getAccessToken()).toBe('access-2');
    // an empty localStorage is always signed out
    localStorage.removeItem(key);
    expect(await b.oidc.getAccessToken()).toBeNull();
  });

  it('ignores malformed and older messages', async () => {
    const b = await openTab('b');
    const other = new BroadcastChannel(SESSION_CHANNEL);
    for (const bad of [
      null,
      'signed_out',
      { type: 'other' },
      { type: 'refreshed' },
      { type: 'refreshed', user: '{' },
      { type: 'refreshed', user: 'null' },
      { type: 'refreshed', user: '{"access_token":"x"}' },
      { type: 'refreshed', user: userString(9, nowSec(), { access_token: '' }) },
      { type: 'refreshed', user: userString(9, T1_IAT - 1) },
    ])
      other.postMessage(bad);
    await deliver();
    expect(b.state()).toBe('in');
    expect(b.loads).not.toHaveBeenCalled();
    expect(await b.oidc.getAccessToken()).toBe('access-0');
    other.close();
  });

  it('closes the channel and listeners on unmount', async () => {
    const b = await openTab('b');
    b.view.unmount();
    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage({ type: 'refreshed', user: userString(9, nowSec()) });
    window.dispatchEvent(new StorageEvent('storage', { key }));
    await deliver();
    expect(b.loads).not.toHaveBeenCalled();
    other.close();
  });
});

describe('fallbacks', () => {
  it('without BroadcastChannel the storage event keeps the tab in step', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const [a, b] = [await openTab('a'), await openTab('b')];
    await act(() => a.oidc.refreshAccessToken('access-0'));
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    await deliver();
    expect(b.loads).toHaveBeenCalledWith('access-1');
    localStorage.removeItem(key);
    window.dispatchEvent(new StorageEvent('storage', { key }));
    await deliver();
    expect([a.state(), b.state()]).toEqual(['out', 'out']);
  });

  it('a page restored from the back/forward cache re-reads localStorage', async () => {
    const b = await openTab('b');
    localStorage.removeItem(key);
    const show = (persisted: boolean) =>
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    show(false);
    await deliver();
    expect(b.state()).toBe('in');
    show(true);
    await deliver();
    expect(b.state()).toBe('out');
  });
});

describe('scheduled refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
  });

  it('replaces the token it was scheduled for, also when a new one has the same expiry', async () => {
    const same = { expires_at: nowSec() + 600 };
    localStorage.setItem(key, userString(0, T1_IAT, same));
    const b = await openTab('b');
    const newer = userString(7, nowSec(), same);
    localStorage.setItem(key, newer);
    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage({ type: 'refreshed', user: newer });
    await waitFor(() => expect(b.loads).toHaveBeenCalledWith('access-7'));
    await act(() => vi.advanceTimersByTimeAsync(530_000));
    expect(refreshes).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(11_000));
    await waitFor(() => expect(refreshes).toEqual(['refresh-7']));
    other.close();
  });

  it('a renewed token that is about to expire as well is not renewed in a loop', async () => {
    expiresIn = 30;
    localStorage.setItem(key, userString(0, T1_IAT, { expires_at: nowSec() + 30 }));
    await openTab('b');
    await waitFor(() => expect(refreshes).toEqual(['refresh-0']));
    await deliver();
    expect(refreshes).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(refreshes).toEqual(['refresh-0', 'refresh-1']));
  });
});

describe('session expired after a new sign-in', () => {
  /** What the callback does: store the new user (userManager fires userLoaded) and reset the status. */
  async function signInAgain(tab: Awaited<ReturnType<typeof openTab>>, n: number) {
    const { User } = await import('oidc-client-ts');
    const { resetAppStatus } = await import('../lib/status.ts');
    const u = User.fromStorageString(userString(n, nowSec() + 5));
    await act(async () => {
      await tab.oidc.userManager.storeUser(u);
      await tab.oidc.userManager.events.load(u);
      resetAppStatus();
    });
  }

  it('a refresh rejected for the old token after the new sign-in is ignored', async () => {
    let release!: () => void;
    refreshRejectAfter = new Promise((r) => (release = r));
    const b = await openTab('b');
    const { getAppStatus } = await import('../lib/status.ts');
    const pending = b.oidc.refreshAccessToken('access-0');
    await waitFor(() => expect(refreshes).toEqual(['refresh-0']));
    await signInAgain(b, 5);
    release();
    let token: string | null = null;
    await act(async () => {
      token = await pending;
    });
    expect(token).toBe('access-5');
    expect(getAppStatus().sessionExpired).toBe(false);
  });

  it('a 401 for the old token after the sign-in is retried with the new token', async () => {
    refreshRejectAfter = Promise.resolve();
    const b = await openTab('b');
    const { getAppStatus } = await import('../lib/status.ts');
    await signInAgain(b, 6);
    let token: string | null = null;
    await act(async () => {
      token = await b.oidc.refreshAccessToken('access-0');
    });
    expect(token).toBe('access-6');
    expect(refreshes).toEqual([]);
    expect(getAppStatus().sessionExpired).toBe(false);
  });

  it('a genuine failure for the current token still marks the session expired', async () => {
    refreshRejectAfter = Promise.resolve();
    const b = await openTab('b');
    const { getAppStatus } = await import('../lib/status.ts');
    await act(async () => {
      await expect(b.oidc.refreshAccessToken('access-0')).rejects.toThrow();
    });
    expect(getAppStatus().sessionExpired).toBe(true);
  });

  it('the expired flag clears when a valid new user arrives from another tab', async () => {
    const b = await openTab('b');
    const { getAppStatus, setAppStatus } = await import('../lib/status.ts');
    setAppStatus({ sessionExpired: true });
    const newer = userString(8, nowSec() + 5);
    localStorage.setItem(key, newer);
    const other = new BroadcastChannel(SESSION_CHANNEL);
    other.postMessage({ type: 'refreshed', user: newer });
    await waitFor(() => expect(b.loads).toHaveBeenCalledWith('access-8'));
    expect(getAppStatus().sessionExpired).toBe(false);
    other.close();
  });

  it('an expired user loaded does not clear the flag', async () => {
    const b = await openTab('b');
    const { getAppStatus, setAppStatus } = await import('../lib/status.ts');
    setAppStatus({ sessionExpired: true });
    const { User } = await import('oidc-client-ts');
    const old = User.fromStorageString(userString(9, nowSec() + 5, { expires_at: nowSec() - 10 }));
    await act(() => b.oidc.userManager.events.load(old));
    expect(getAppStatus().sessionExpired).toBe(true);
  });

  it('on the callback page an expired old user is not refreshed before the callback settles', async () => {
    refreshRejectAfter = Promise.resolve();
    localStorage.setItem(key, userString(0, T1_IAT, { expires_at: nowSec() - 60 }));
    // old-version leftovers next to it
    localStorage.setItem('oidc.user:https://old.example/realms/x:organizer', '{"broken":');
    localStorage.setItem('organizer.legacy', 'x');
    window.history.replaceState(null, '', '/auth/callback?code=c&state=s');
    try {
      const b = await openTab('b');
      const { getAppStatus } = await import('../lib/status.ts');
      vi.spyOn(b.oidc.userManager, 'signinRedirectCallback').mockImplementation(async () => {
        const { User } = await import('oidc-client-ts');
        const u = User.fromStorageString(userString(4, nowSec() + 5));
        await b.oidc.userManager.storeUser(u);
        await b.oidc.userManager.events.load(u);
        return u;
      });
      await deliver();
      expect(refreshes).toEqual([]);
      await act(async () => {
        expect(await b.session().completeSignIn(window.location.href)).toBe(true);
      });
      await deliver();
      expect(refreshes).toEqual([]);
      expect(getAppStatus().sessionExpired).toBe(false);
      expect(await b.oidc.getAccessToken()).toBe('access-4');
    } finally {
      window.history.replaceState(null, '', '/');
      localStorage.removeItem('oidc.user:https://old.example/realms/x:organizer');
      localStorage.removeItem('organizer.legacy');
    }
  });
});

describe('offline sessions (offline_access)', () => {
  it('requests the offline_access scope', async () => {
    const { userManager } = await import('./oidc.tsx');
    expect(userManager.settings.scope).toBe('openid profile email offline_access');
  });

  it('after hours of sleep (SSO session gone) the offline token refreshes via the token endpoint only', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true });
    localStorage.setItem(key, userString(0, T1_IAT, { expires_at: nowSec() + 300 }));
    const b = await openTab('b');
    // the device sleeps for 2 hours: the access token and the SSO session are long expired
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    await act(() => vi.advanceTimersByTimeAsync(300_000));
    await waitFor(() => expect(refreshes).toEqual(['refresh-0']));
    const { getAppStatus } = await import('../lib/status.ts');
    expect(getAppStatus().sessionExpired).toBe(false);
    expect(await b.oidc.getAccessToken()).toBe('access-1');
    expect(calls.filter((c) => c !== 'discovery')).toEqual(['token:refresh_token']);
  });

  it('invalid_grant on refresh (offline session revoked or expired) shows "Session expired"', async () => {
    refreshRejectAfter = Promise.resolve();
    const b = await openTab('b');
    const { getAppStatus } = await import('../lib/status.ts');
    await act(async () => {
      await expect(b.oidc.refreshAccessToken('access-0')).rejects.toThrow();
    });
    expect(getAppStatus().sessionExpired).toBe(true);
  });

  it('sign-out revokes the refresh token, then clears local state, then end-session', async () => {
    const b = await openTab('b');
    const order: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await fakeFetch(input, init);
        if (String(input).endsWith('/revoke')) order.push('revoke');
        return res;
      }),
    );
    const post = BroadcastChannel.prototype.postMessage;
    vi.spyOn(BroadcastChannel.prototype, 'postMessage').mockImplementation(function (
      this: BroadcastChannel,
      message: unknown,
    ) {
      if ((message as { type?: string }).type === 'signed_out') order.push('broadcast');
      post.call(this, message);
    });
    vi.spyOn(b.oidc.userManager, 'removeUser').mockImplementation(async () => {
      order.push('remove');
      localStorage.removeItem(key);
      await b.oidc.userManager.events.unload();
    });
    vi.spyOn(b.oidc.userManager, 'signoutRedirect').mockImplementation(async () => {
      order.push(`end-session:${calls.includes('revoke')}`);
    });
    await act(() => b.session().signOut());
    expect(revoked).toEqual(['refresh-0:refresh_token:organizer']);
    expect(order).toEqual(['revoke', 'remove', 'broadcast', 'end-session:true']);
    expect(calls.indexOf('revoke')).toBeGreaterThan(-1);
    expect(sessionStorage.getItem('organizer.signout-note')).toBeNull();
    expect(b.state()).toBe('out');
  });

  it.each([500, 'network'] as const)(
    'a failed revoke (%s) does not block the sign-out and leaves the note',
    async (answer) => {
      revokeAnswer = answer;
      const b = await openTab('b');
      const end = vi.spyOn(b.oidc.userManager, 'signoutRedirect').mockResolvedValue();
      await act(() => b.session().signOut());
      expect(end).toHaveBeenCalled();
      expect(localStorage.getItem(key)).toBeNull();
      expect(b.state()).toBe('out');
      const { takeSignOutNote, SIGNOUT_REVOKE_FAILED } = await import('./signout-note.ts');
      // this page load (the /signin shown before the redirect) shows it and keeps it for the next
      expect(takeSignOutNote()).toBe(SIGNOUT_REVOKE_FAILED);
      expect(takeSignOutNote()).toBe(SIGNOUT_REVOKE_FAILED);
      // the page loaded after the end-session redirect takes it once
      vi.resetModules();
      const next = await import('./signout-note.ts');
      expect(next.takeSignOutNote()).toBe(SIGNOUT_REVOKE_FAILED);
      expect(next.takeSignOutNote()).toBeNull();
    },
  );

  it('without offline_access granted it keeps working with the normal refresh token, warning once', async () => {
    grantedScope = 'openid profile email';
    localStorage.setItem(key, userString(0, T1_IAT));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const b = await openTab('b');
      await act(() => b.oidc.refreshAccessToken('access-0'));
      await act(() => b.oidc.refreshAccessToken('access-1'));
      expect(refreshes).toEqual(['refresh-0', 'refresh-1']);
      expect(await b.oidc.getAccessToken()).toBe('access-2');
      expect(warn.mock.calls.filter(([m]) => String(m).includes('offline_access'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('sign out everywhere revokes this device and opens the account console', async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, 'location', {
      value: { ...original, assign, pathname: '/', href: original.href, origin: original.origin },
      configurable: true,
    });
    try {
      const b = await openTab('b');
      await act(() => b.session().signOutEverywhere());
      expect(revoked).toEqual(['refresh-0:refresh_token:organizer']);
      expect(localStorage.getItem(key)).toBeNull();
      expect(assign).toHaveBeenCalledWith(
        'https://auth.zettelkast.com/realms/myapps/account/applications',
      );
    } finally {
      Object.defineProperty(window, 'location', { value: original, configurable: true });
    }
  });

  it('switching account revokes the token too (best effort)', async () => {
    const b = await openTab('b');
    vi.spyOn(b.oidc.userManager, 'signinRedirect').mockResolvedValue();
    await act(() => b.session().switchAccount());
    expect(revoked).toEqual(['refresh-0:refresh_token:organizer']);
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('a refresh failing after the sign-out started does not show "Session expired"', async () => {
    let release!: () => void;
    refreshRejectAfter = new Promise((r) => (release = r));
    const b = await openTab('b');
    const { getAppStatus } = await import('../lib/status.ts');
    vi.spyOn(b.oidc.userManager, 'signoutRedirect').mockResolvedValue();
    // the refresh holds the lock; the sign-out (revoke) queues behind it
    const pending = b.oidc.refreshAccessToken('access-0');
    await waitFor(() => expect(refreshes).toEqual(['refresh-0']));
    const out = b.session().signOut();
    release();
    let token: string | null = 'x';
    await act(async () => {
      token = await pending;
      await out;
    });
    expect(token).toBeNull();
    expect(getAppStatus().sessionExpired).toBe(false);
    expect(b.state()).toBe('out');
    expect(revoked).toEqual(['refresh-0:refresh_token:organizer']);
  });

  it('a refresh queued behind the sign-out never runs and shows no "Session expired"', async () => {
    const b = await openTab('b');
    const { getAppStatus } = await import('../lib/status.ts');
    vi.spyOn(b.oidc.userManager, 'signoutRedirect').mockResolvedValue();
    let token: string | null = 'x';
    await act(async () => {
      const out = b.session().signOut();
      const queued = b.oidc.refreshAccessToken('access-0');
      token = await queued;
      await out;
    });
    await deliver();
    expect(token).toBeNull();
    expect(refreshes).toEqual([]);
    expect(revoked).toEqual(['refresh-0:refresh_token:organizer']);
    expect(getAppStatus().sessionExpired).toBe(false);
    expect(b.state()).toBe('out');
  });

  it('a refresh that outlives the 5 s lock wait never signs the user in again', async () => {
    let answer!: () => void;
    refreshAnswerAfter = new Promise((r) => (answer = r));
    const b = await openTab('b');
    vi.spyOn(b.oidc.userManager, 'signoutRedirect').mockResolvedValue();
    // the refresh holds the lock while the token endpoint is slow
    const pending = b.oidc.refreshAccessToken('access-0');
    await waitFor(() => expect(refreshes).toEqual(['refresh-0']));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const out = b.session().signOut();
    await vi.advanceTimersByTimeAsync(5_100);
    vi.useRealTimers();
    await act(() => out);
    expect(localStorage.getItem(key)).toBeNull();
    // the token endpoint answers at last (after about 6 s)
    answer();
    let token: string | null = 'x';
    await act(async () => {
      token = await pending;
    });
    await deliver();
    expect(token).toBeNull();
    expect(localStorage.getItem(key)).toBeNull();
    expect(revoked).toEqual(['refresh-1:refresh_token:organizer']);
    expect(b.state()).toBe('out');
  });

  it('the wait for the refresh lock in sign-out is bounded by 5 s', async () => {
    const b = await openTab('b');
    // another tab's refresh holds the lock and never lets go
    Object.defineProperty(navigator, 'locks', {
      value: { request: () => new Promise(() => {}) } satisfies LockManagerLike,
      configurable: true,
    });
    const end = vi.spyOn(b.oidc.userManager, 'signoutRedirect').mockResolvedValue();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let done = false;
    const out = b
      .session()
      .signOut()
      .then(() => (done = true));
    await vi.advanceTimersByTimeAsync(4_900);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    vi.useRealTimers();
    await act(() => out);
    expect(done).toBe(true);
    expect(end).toHaveBeenCalled();
    expect(revoked).toEqual([]);
    expect(localStorage.getItem(key)).toBeNull();
    const { takeSignOutNote, SIGNOUT_REVOKE_FAILED } = await import('./signout-note.ts');
    expect(takeSignOutNote()).toBe(SIGNOUT_REVOKE_FAILED);
  });
});
