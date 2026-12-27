import {
  OIDC_SCOPE,
  accountApplicationsUrl,
  hasOfflineAccess,
  revocationEndpointOf,
  revokeRefreshToken,
  type RevokeResult,
} from '@organizer/shared';
import { User, UserManager, WebStorageStateStore } from 'oidc-client-ts';
import { clearRecent } from '../lib/recent.ts';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { AuthProvider, useAuth } from 'react-oidc-context';
import { config } from '../config.ts';
import { resetAppStatus, setAppStatus } from '../lib/status.ts';
import { REFRESH_LOCK, createSingleRefresher, type LockManagerLike } from './refresher.ts';
import { openSessionChannel, type SessionChannel, type SessionEvent } from './session-channel.ts';
import { SessionContext, type IdentityProvider, type Session } from './session.tsx';
import { clearSignOutNote, setSignOutNote } from './signout-note.ts';

/**
 * oidc-client-ts for the public client `organizer` (Authorization Code + PKCE S256, no client
 * secret). The user (tokens) lives in localStorage, shared by the tabs; automatic silent renew is
 * off: `scheduleRefresh` renews ~60 s before expiry through the single refresher (Web Lock).
 * The scope includes `offline_access` (ADR-027): the refresh token is an offline token, so a refresh
 * works after the SSO session ended (only the token endpoint is used, never an iframe).
 */
export const userManager = new UserManager({
  authority: config.oidcAuthority,
  client_id: config.oidcClientId,
  redirect_uri: config.oidcRedirectUri,
  post_logout_redirect_uri: config.oidcPostLogoutUri,
  response_type: 'code',
  scope: OIDC_SCOPE,
  automaticSilentRenew: false,
  monitorSession: false,
  loadUserInfo: false,
  userStore: new WebStorageStateStore({ store: window.localStorage }),
});

/** The localStorage key of the stored user (oidc-client-ts: `oidc.user:<authority>:<client_id>`). */
export const USER_STORE_KEY = `oidc.user:${config.oidcAuthority}:${config.oidcClientId}`;

/** Seconds before the access token's expiry at which it is renewed. */
export const REFRESH_LEAD_SEC = 60;

/**
 * Seconds before a just renewed token is renewed again: near the end of the SSO session Keycloak caps
 * every new token at the same expiry, which must not become a refresh loop.
 */
const RENEWED_WAIT_SEC = 30;

/**
 * The user this tab shows: undefined until read, null when signed out. Kept by `useCrossTabSync`
 * from the userManager events.
 */
let tabUser: User | null | undefined;

/** The last user received from another tab; localStorage may still show the one before it. */
let received: User | null = null;

/** The open channel to the other tabs (while the provider is mounted). */
let channel: SessionChannel | null = null;

/** Whether `a` was issued before `b` (id token `iat`; the expiry when that does not tell). */
function isOlder(a: User, b: User): boolean {
  const [ia, ib] = [a.profile.iat, b.profile.iat];
  if (ia !== undefined && ib !== undefined && ia !== ib) return ia < ib;
  return (a.expires_at ?? 0) < (b.expires_at ?? 0);
}

/** The newer of localStorage and the last received user; an empty localStorage = signed out. */
async function readShared(): Promise<User | null> {
  const stored = await userManager.getUser();
  if (!stored) received = null;
  if (!stored || !received || received.access_token === stored.access_token) return stored;
  return isOlder(received, stored) ? stored : received;
}

/**
 * Set when this tab starts a sign-out (sign out, everywhere, switch account, deletion): from then on
 * no refresh runs and no refresh result or failure counts, so a refresh queued behind the Web Lock
 * never shows "Session expired" after the user is gone. Cleared by a completed sign-in.
 */
let signingOut = false;

/** Counts the sign-outs (this tab's and the ones other tabs announced): a refresh that outlived one is void. */
let signOutGeneration = 0;

/** The shared user, or null once this tab is signed out or signing out (its localStorage view may lag). */
async function currentUser(): Promise<User | null> {
  return tabUser === null || signingOut ? null : readShared();
}

let warnedNoOffline = false;

/**
 * Keycloak may not grant `offline_access` (the realm role is missing): the normal refresh token then
 * works until the SSO session ends. Warns once per page session; never fails the sign-in.
 */
function checkOfflineAccess(u: User): void {
  if (warnedNoOffline || hasOfflineAccess(u.scope)) return;
  warnedNoOffline = true;
  console.warn(
    'offline_access was not granted: the sign-in lasts only as long as the Keycloak SSO session.',
  );
}

const locks = () => (navigator as { locks?: LockManagerLike }).locks;

/** The longest wait for the revocation fetch, and for the refresh lock before it, in sign-out. */
const REVOKE_TIMEOUT_MS = 5_000;

/** Revokes one refresh token at Keycloak's revocation endpoint (RFC 7009). */
async function revokeToken(token: string): Promise<RevokeResult> {
  let endpoint: string;
  try {
    endpoint = (await userManager.metadataService.getRevocationEndpoint(false)) as string;
  } catch {
    endpoint = revocationEndpointOf(config.oidcAuthority);
  }
  return revokeRefreshToken({
    revocationEndpoint: endpoint,
    clientId: config.oidcClientId,
    token,
    fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS) }),
  });
}

/**
 * Revokes the stored refresh token (the offline session) at Keycloak, best effort, under the refresh
 * lock so it is the latest (a rotated one would leave the session alive). Never throws.
 */
async function revokeStored(): Promise<RevokeResult> {
  let gaveUp = false;
  const run = async (): Promise<RevokeResult> => {
    // the lock came after the wait was given up: the sign-out went on without it
    if (gaveUp) return 'failed';
    const token = (await readShared())?.refresh_token;
    if (!token) return 'ok';
    return revokeToken(token);
  };
  const l = locks();
  if (!l) return run().catch(() => 'failed' as const);
  // a refresh holding the lock (a slow token endpoint) must not keep the user from signing out
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<RevokeResult>((resolve) => {
    timer = setTimeout(() => {
      gaveUp = true;
      resolve('failed');
    }, REVOKE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      l.request(REFRESH_LOCK, () => {
        // acquired in time: the fetch has its own timeout
        if (!gaveUp) clearTimeout(timer);
        return run();
      }),
      timeout,
    ]);
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Revokes, then drops our tokens and tells the other tabs; with `note` a failed revoke leaves a note
 * for the sign-in screen (sign-out only: the other paths do not land there).
 */
async function dropSession(note: boolean): Promise<void> {
  signingOut = true;
  signOutGeneration += 1;
  if ((await revokeStored()) === 'failed' && note) setSignOutNote();
  clearRecent();
  await userManager.removeUser();
  received = null;
  channel?.post({ type: 'signed_out' });
}

/** Exactly one refresher per browser (see refresher.ts). */
const refreshOnce = createSingleRefresher<User>({
  locks: locks(),
  readStored: currentUser,
  refresh: async (stored) => {
    if (!stored.refresh_token) throw new Error('no refresh token');
    const generation = signOutGeneration;
    // signinSilent reads localStorage: never let it reuse the rotated refresh token of a lagging view
    if (stored === received) await userManager.storeUser(stored);
    // With a refresh token signinSilent runs the refresh_token grant (no iframe) and stores the user.
    const u = await userManager.signinSilent();
    if (!u) throw new Error('refresh returned no user');
    if (signingOut || generation !== signOutGeneration) {
      // a sign-out began meanwhile (its lock wait timed out): never sign in again with this token;
      // drop what signinSilent stored and revoke the rotated refresh token (best effort)
      await userManager.removeUser();
      if (u.refresh_token) await revokeToken(u.refresh_token).catch(() => undefined);
      return null;
    }
    checkOfflineAccess(u);
    received = null;
    channel?.post({ type: 'refreshed', user: u.toStorageString() });
    return u;
  },
});

/**
 * A fresh access token (renewed by this tab or another), or null when the session is gone;
 * `staleToken` is the token to replace (null: unknown). A failure while online marks the session
 * expired (ON-06); offline it only waits (CE, ON-06 c6).
 */
export async function refreshAccessToken(staleToken: string | null): Promise<string | null> {
  // the token this refresh is for: a failure counts only while it is still the current one
  const forToken = staleToken ?? (await currentUser())?.access_token ?? null;
  try {
    const u = await refreshOnce(staleToken);
    // signed out (or signing out) meanwhile: never load the user again
    if (tabUser === null || signingOut) return null;
    if (u && u.access_token !== tabUser?.access_token) {
      // refreshed by another tab: let react-oidc-context see it in this tab too
      await userManager.events.load(u);
    }
    return u?.access_token ?? null;
  } catch (err) {
    // the session is being dropped on purpose: a refresh failure then is no "Session expired"
    if (signingOut) return null;
    // a newer user was stored meanwhile (a sign-in, another tab): the failure belongs to an older
    // token (its refresh token is dead or rotated); use the current one, never "session expired"
    const now = await currentUser();
    if (now && now.access_token !== forToken && !now.expired) {
      if (now.access_token !== tabUser?.access_token) await userManager.events.load(now);
      return now.access_token;
    }
    if (navigator.onLine !== false) setAppStatus({ sessionExpired: true });
    throw err;
  }
}

/** The current access token for the API client. */
export async function getAccessToken(): Promise<string | null> {
  return (await currentUser())?.access_token ?? null;
}

/** Another tab signed out: so does this one, without reading localStorage (it may lag). */
async function applySignedOut(): Promise<void> {
  signOutGeneration += 1;
  received = null;
  await userManager.events.unload();
}

/** Applies a message of another tab. Never posts: that would echo between the tabs. */
async function applySessionEvent(event: SessionEvent): Promise<void> {
  if (event.type === 'signed_out') return applySignedOut();
  // late messages: never sign a signed-out tab in again, never go back to an older token
  if (!tabUser || isOlder(event.user, tabUser)) return;
  received = event.user;
  await userManager.events.load(event.user);
}

/** Brings this tab in line with localStorage. */
async function syncFromStorage(): Promise<void> {
  const u = await readShared();
  if (u) await userManager.events.load(u);
  else await applySignedOut();
}

/**
 * Keeps this tab in step with the others: the BroadcastChannel, the storage event on the shared user
 * store as the fallback, and a re-read when the page returns from the back/forward cache (a frozen page
 * misses both).
 */
function useCrossTabSync() {
  useEffect(() => {
    const offLoaded = userManager.events.addUserLoaded((u) => {
      tabUser = u;
      // a valid user (sign-in, another tab's refresh): whatever expired before is over
      if (!u.expired) setAppStatus({ sessionExpired: false });
    });
    const offUnloaded = userManager.events.addUserUnloaded(() => {
      tabUser = null;
    });
    void userManager.getUser().then((u) => {
      if (tabUser === undefined) tabUser = u;
    });
    const own = openSessionChannel((event) => void applySessionEvent(event));
    channel = own;
    const onStorage = (e: StorageEvent) => {
      if (e.key === USER_STORE_KEY || e.key === null) void syncFromStorage();
    };
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) void syncFromStorage();
    };
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', onPageShow);
      own.close();
      if (channel === own) channel = null;
      offLoaded();
      offUnloaded();
    };
  }, []);
}

/** The longest wait for the callback before scheduled refreshes run anyway. */
const CALLBACK_WAIT_MS = 15_000;

/** The path of the sign-in callback (`/auth/callback`). */
const CALLBACK_PATH = new URL(config.oidcRedirectUri, window.location.origin).pathname;

/**
 * Settles when the sign-in callback of this page load is done (at once when this page is not the
 * callback). Until then the stored user may be the old one, whose refresh token is dead: never
 * refresh it (Keycloak rejects it and the rejection would show "session expired").
 */
let callbackSettled: Promise<unknown> = Promise.resolve();
let settleCallback: (() => void) | null = null;
if (window.location.pathname === CALLBACK_PATH) {
  callbackSettled = new Promise<void>((r) => (settleCallback = r));
  // a callback page that never completes a sign-in (kc_action return) must not stop renewing
  setTimeout(() => settleCallback?.(), CALLBACK_WAIT_MS);
}

/** Renews the token REFRESH_LEAD_SEC before it expires (and at once if it already has). */
function useScheduledRefresh(expiresAt: number | undefined, token: string | undefined) {
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    const renewed = last.current !== undefined && last.current !== token;
    last.current = token;
    if (expiresAt === undefined || token === undefined) return;

    let onOnline: (() => void) | undefined;
    const run = () => {
      if (navigator.onLine === false) {
        onOnline = () => {
          window.removeEventListener('online', onOnline!);
          run();
        };
        window.addEventListener('online', onOnline);
        return;
      }
      void callbackSettled.then(() => {
        if (cancelled) return;
        // the callback stored another user: its own schedule takes over
        if (tabUser && tabUser.access_token !== token) return;
        refreshAccessToken(token).catch(() => undefined);
      });
    };
    let cancelled = false;
    const delay = Math.max(
      renewed ? RENEWED_WAIT_SEC * 1000 : 0,
      expiresAt * 1000 - REFRESH_LEAD_SEC * 1000 - Date.now(),
    );
    const timer = setTimeout(run, Math.min(delay, 2_147_000_000));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (onOnline) window.removeEventListener('online', onOnline);
    };
    // the token too: a renewed one may have the same expiry
  }, [expiresAt, token]);
}

/** Callbacks already processed (StrictMode runs effects twice; a code is single use). */
const callbacks = new Map<string, Promise<boolean>>();

function SessionBridge({ children }: { children: ReactNode }) {
  const auth = useAuth();
  useCrossTabSync();
  useScheduledRefresh(auth.user?.expires_at, auth.user?.access_token);
  const session = useMemo<Session>(
    () => ({
      isLoading: auth.isLoading,
      signedIn: !!auth.user,
      signIn: async (idp: IdentityProvider) => {
        await userManager.signinRedirect({ extraQueryParams: { kc_idp_hint: idp } });
      },
      signOut: async () => {
        // revokes the offline token (best effort), removes the stored user and tells the other tabs
        // first (also if the redirect then fails), then end-session with id_token_hint
        signingOut = true;
        const user = await userManager.getUser();
        await dropSession(true);
        try {
          await userManager.signoutRedirect({ id_token_hint: user?.id_token });
        } catch (err) {
          clearSignOutNote();
          throw err;
        }
      },
      signOutEverywhere: async () => {
        // this device's token is revoked; the other devices' offline sessions are revoked by the
        // user in the account console (no admin-free API for that, ADR-027)
        await dropSession(true);
        window.location.assign(accountApplicationsUrl(config.oidcAuthority));
      },
      deleteAccount: async () => {
        await dropSession(false);
        await userManager.signinRedirect({ extraQueryParams: { kc_action: 'delete_account' } });
      },
      switchAccount: async () => {
        await dropSession(false);
        await userManager.signinRedirect({ prompt: 'login' });
      },
      completeSignIn: (url: string) => {
        let p = callbacks.get(url);
        if (!p) {
          p = (async () => {
            try {
              const u = await userManager.signinRedirectCallback(url);
              checkOfflineAccess(u);
              signingOut = false;
              received = null;
              resetAppStatus();
              // the other tabs (maybe showing "session expired") take the new user at once
              channel?.post({ type: 'refreshed', user: u.toStorageString() });
              return true;
            } catch {
              // a late or duplicate callback (state already used, e.g. a second tab): fine when a
              // user is signed in already
              return !!(await userManager.getUser());
            }
          })();
          void p.finally(() => {
            settleCallback?.();
            settleCallback = null;
          });
          callbacks.set(url, p);
        }
        return p;
      },
    }),
    [auth.isLoading, auth.user],
  );
  return <SessionContext.Provider value={session}>{children}</SessionContext.Provider>;
}

/** react-oidc-context around the app, exposed to the screens as `useSession()`. */
export function OidcSessionProvider({ children }: { children: ReactNode }) {
  return (
    <AuthProvider userManager={userManager} skipSigninCallback>
      <SessionBridge>{children}</SessionBridge>
    </AuthProvider>
  );
}
