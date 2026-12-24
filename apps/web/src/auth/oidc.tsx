import { User, UserManager, WebStorageStateStore } from 'oidc-client-ts';
import { useEffect, useMemo, type ReactNode } from 'react';
import { AuthProvider, useAuth } from 'react-oidc-context';
import { config } from '../config.ts';
import { resetAppStatus, setAppStatus } from '../lib/status.ts';
import { createSingleRefresher, type LockManagerLike } from './refresher.ts';
import { SessionContext, type IdentityProvider, type Session } from './session.tsx';

/**
 * oidc-client-ts for the public client `organizer` (Authorization Code + PKCE S256, no client
 * secret). The user (tokens) lives in localStorage, shared by the tabs; automatic silent renew is
 * off: `scheduleRefresh` renews ~60 s before expiry through the single refresher (Web Lock).
 */
export const userManager = new UserManager({
  authority: config.oidcAuthority,
  client_id: config.oidcClientId,
  redirect_uri: config.oidcRedirectUri,
  post_logout_redirect_uri: config.oidcPostLogoutUri,
  response_type: 'code',
  scope: 'openid profile email',
  automaticSilentRenew: false,
  monitorSession: false,
  loadUserInfo: false,
  userStore: new WebStorageStateStore({ store: window.localStorage }),
});

/** The localStorage key of the stored user (oidc-client-ts: `oidc.user:<authority>:<client_id>`). */
export const USER_STORE_KEY = `oidc.user:${config.oidcAuthority}:${config.oidcClientId}`;

/** Seconds before the access token's expiry at which it is renewed. */
export const REFRESH_LEAD_SEC = 60;

/** Exactly one refresher per browser (see refresher.ts). */
const refreshOnce = createSingleRefresher<User & { expiresAt: number }>({
  locks: (navigator as { locks?: LockManagerLike }).locks,
  readStored: async () => {
    const u = await userManager.getUser();
    return u ? Object.assign(u, { expiresAt: u.expires_at ?? 0 }) : null;
  },
  refresh: async () => {
    const current = await userManager.getUser();
    if (!current?.refresh_token) throw new Error('no refresh token');
    // With a refresh token signinSilent runs the refresh_token grant (no iframe) and stores the user.
    const u = await userManager.signinSilent();
    if (!u) throw new Error('refresh returned no user');
    return Object.assign(u, { expiresAt: u.expires_at ?? 0 });
  },
});

/**
 * A fresh access token (renewed by this tab or another), or null when the session is gone. A
 * failure while online marks the session expired (ON-06); offline it only waits (CE, ON-06 c6).
 */
export async function refreshAccessToken(): Promise<string | null> {
  const current = await userManager.getUser();
  try {
    const u = await refreshOnce(current?.expires_at ?? null);
    if (u && u.expiresAt !== current?.expires_at) {
      // refreshed by another tab: let react-oidc-context see it in this tab too
      await userManager.events.load(u);
    }
    return u?.access_token ?? null;
  } catch (err) {
    if (navigator.onLine !== false) setAppStatus({ sessionExpired: true });
    throw err;
  }
}

/** The current access token for the API client. */
export async function getAccessToken(): Promise<string | null> {
  return (await userManager.getUser())?.access_token ?? null;
}

/** Keeps this tab in step with the others (storage event on the shared user store). */
function useCrossTabSync() {
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== USER_STORE_KEY && e.key !== null) return;
      void (async () => {
        const u = await userManager.getUser();
        // another tab signed out: so does this one
        if (!u) await userManager.events.unload();
        else await userManager.events.load(u);
      })();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
}

/** Renews the token REFRESH_LEAD_SEC before it expires (and at once if it already has). */
function useScheduledRefresh(expiresAt: number | undefined) {
  useEffect(() => {
    if (expiresAt === undefined) return;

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
      refreshAccessToken().catch(() => undefined);
    };
    const delay = Math.max(0, expiresAt * 1000 - REFRESH_LEAD_SEC * 1000 - Date.now());
    const timer = setTimeout(run, Math.min(delay, 2_147_000_000));
    return () => {
      clearTimeout(timer);
      if (onOnline) window.removeEventListener('online', onOnline);
    };
  }, [expiresAt]);
}

/** Callbacks already processed (StrictMode runs effects twice; a code is single use). */
const callbacks = new Map<string, Promise<boolean>>();

function SessionBridge({ children }: { children: ReactNode }) {
  const auth = useAuth();
  useCrossTabSync();
  useScheduledRefresh(auth.user?.expires_at);
  const session = useMemo<Session>(
    () => ({
      isLoading: auth.isLoading,
      signedIn: !!auth.user,
      signIn: async (idp: IdentityProvider) => {
        await userManager.signinRedirect({ extraQueryParams: { kc_idp_hint: idp } });
      },
      signOut: async () => {
        // removes the stored user first (every tab follows), then end-session with id_token_hint
        await userManager.signoutRedirect();
      },
      completeSignIn: (url: string) => {
        let p = callbacks.get(url);
        if (!p) {
          p = (async () => {
            try {
              await userManager.signinRedirectCallback(url);
              resetAppStatus();
              return true;
            } catch {
              // a late or duplicate callback (state already used, e.g. a second tab): fine when a
              // user is signed in already
              return !!(await userManager.getUser());
            }
          })();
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
