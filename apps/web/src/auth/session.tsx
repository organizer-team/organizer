import { createContext, useContext } from 'react';

/** Identity providers offered on the sign-in screen (`kc_idp_hint`). */
export type IdentityProvider = 'google' | 'github';

/**
 * The signed-in session as the screens see it; provided by `OidcSessionProvider` in the app and by a
 * fake in tests and stories, so screens never touch oidc-client-ts directly.
 */
export interface Session {
  /** True until the stored user has been read. */
  isLoading: boolean;
  /** A stored user exists (its access token may be expired; the refresher renews it). */
  signedIn: boolean;
  /** Starts Authorization Code + PKCE at Keycloak with `kc_idp_hint`. */
  signIn: (idp: IdentityProvider) => Promise<void>;
  /**
   * Revokes this device's offline token (best effort; a failure leaves a note for the sign-in
   * screen), then RP-initiated logout (end-session with `id_token_hint`); every tab follows.
   */
  signOut: () => Promise<void>;
  /**
   * Revokes this device's token, signs out locally and opens the Keycloak account console
   * (Applications), where the user revokes the offline sessions of every other device.
   */
  signOutEverywhere: () => Promise<void>;
  /** Finishes the redirect at `/auth/callback`; resolves true when a user is signed in afterwards. */
  completeSignIn: (url: string) => Promise<boolean>;
  /**
   * After `DELETE /api/me` (ADR-025): drops only our own tokens (no end-session) and starts an auth
   * request with `kc_action=delete_account`, so Keycloak deletes the sign-in account.
   */
  deleteAccount: () => Promise<void>;
  /**
   * "Try another account" (ON-02 c2): drops only our own tokens (no end-session) and starts sign-in
   * again with `prompt=login`, so Keycloak asks for credentials instead of reusing its session.
   */
  switchAccount: () => Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('useSession outside SessionContext');
  return s;
}
