/**
 * Build-time configuration (Vite env, see `apps/web/.env.example`). The defaults suit the dev server
 * on http://localhost:5173 against a local API and the shared Keycloak realm.
 */
const env = import.meta.env;

const origin = typeof window === 'undefined' ? 'http://localhost:5173' : window.location.origin;

/** `ws(s)://<host>/collab` of the page's own origin (dev: the Vite proxy forwards it to collab). */
function sameOriginCollab(): string {
  if (typeof window === 'undefined') return 'ws://localhost:5173/collab';
  const { protocol, host } = window.location;
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}/collab`;
}

function trimSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

export const config = {
  /** Empty: same origin (dev: the Vite proxy forwards `/api` to http://localhost:3000). */
  apiUrl: trimSlash(env.VITE_API_URL || ''),
  oidcAuthority: trimSlash(env.VITE_OIDC_AUTHORITY || 'https://auth.zettelkast.com/realms/myapps'),
  oidcClientId: env.VITE_OIDC_CLIENT_ID || 'organizer',
  oidcRedirectUri: env.VITE_OIDC_REDIRECT_URI || `${origin}/auth/callback`,
  oidcPostLogoutUri: env.VITE_OIDC_POST_LOGOUT_URI || `${origin}/`,
  /** The co-editing server (Hocuspocus WebSocket); empty: `ws(s)://<this host>/collab`. */
  collabUrl: trimSlash(env.VITE_COLLAB_URL || sameOriginCollab()),
  /** The build's version (git SHA, `__APP_VERSION__` from vite.config.ts); `dev` otherwise. */
  appVersion: typeof __APP_VERSION__ === 'string' && __APP_VERSION__ ? __APP_VERSION__ : 'dev',
} as const;
