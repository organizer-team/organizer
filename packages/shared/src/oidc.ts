/**
 * OIDC helpers shared by the web client and the future mobile client (no oidc-client-ts, no DOM):
 * the requested scope, whether Keycloak granted offline access, the token revocation (RFC 7009) and
 * the account console page where a user revokes the offline sessions of the client (ADR-027).
 */

/** The scope Organizer requests: `offline_access` makes the refresh token an offline token. */
export const OIDC_SCOPE = 'openid profile email offline_access';

/** Whether a granted scope string (token response `scope`) contains `offline_access`. */
export function hasOfflineAccess(scope: string | null | undefined): boolean {
  return typeof scope === 'string' && scope.split(/\s+/).includes('offline_access');
}

/** Keycloak's revocation endpoint of an issuer (discovery `revocation_endpoint` is preferred). */
export function revocationEndpointOf(issuer: string): string {
  return `${issuer.replace(/\/+$/, '')}/protocol/openid-connect/revoke`;
}

/**
 * The Keycloak account console page listing the applications with their offline sessions
 * ("Applications", account console v3: path routing under `<issuer>/account/`).
 */
export function accountApplicationsUrl(issuer: string): string {
  return `${issuer.replace(/\/+$/, '')}/account/applications`;
}

export type RevokeResult = 'ok' | 'failed';

/** The part of `fetch` the revocation uses (no DOM types: shared with React Native). */
export type RevokeFetch = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean }>;

export interface RevokeRefreshTokenOptions {
  revocationEndpoint: string;
  clientId: string;
  token: string;
  /** The caller adds its own timeout (web: `AbortSignal.timeout`); a rejection is `failed`. */
  fetch: RevokeFetch;
}

/** `application/x-www-form-urlencoded` of a flat record. */
function formBody(fields: Record<string, string>): string {
  return Object.entries(fields)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`.replace(/%20/g, '+'))
    .join('&');
}

/**
 * Revokes a refresh token (public client: `client_id`, no secret). Never throws: a network error, a
 * timeout or a non-2xx answer is `failed` (the caller signs out locally anyway).
 */
export async function revokeRefreshToken(opts: RevokeRefreshTokenOptions): Promise<RevokeResult> {
  try {
    const res = await opts.fetch(opts.revocationEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formBody({
        token: opts.token,
        token_type_hint: 'refresh_token',
        client_id: opts.clientId,
      }),
    });
    return res.ok ? 'ok' : 'failed';
  } catch {
    return 'failed';
  }
}
