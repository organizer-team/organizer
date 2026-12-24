/**
 * Build-time configuration (Vite env, see `apps/web/.env.example`). The defaults suit the dev server
 * on http://localhost:5173 against a local API and the shared Keycloak realm.
 */
const env = import.meta.env;

const origin = typeof window === 'undefined' ? 'http://localhost:5173' : window.location.origin;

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
} as const;
