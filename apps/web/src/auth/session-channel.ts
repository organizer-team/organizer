import { User } from 'oidc-client-ts';

/**
 * Tells the other tabs of this browser about user changes (BroadcastChannel, same origin only). The
 * `storage` event does the same through localStorage, but another tab's view of localStorage may lag;
 * a message carries the new user itself. Sign-in is not sent: it stays with the `storage` event, so no
 * waiting tab takes the return target before the tab that signed in.
 */
export const SESSION_CHANNEL = 'organizer.session';

export type SessionMessage =
  /** This tab renewed the tokens; `user` is the stored user string (tokens: never log it). */
  | { type: 'refreshed'; user: string }
  /** This tab signed out (the stored user is already removed). */
  | { type: 'signed_out' };

export type SessionEvent = { type: 'refreshed'; user: User } | { type: 'signed_out' };

export interface SessionChannel {
  post: (message: SessionMessage) => void;
  close: () => void;
}

/** A stored user string as a User, or null when it is not one. */
function parseUser(value: unknown): User | null {
  if (typeof value !== 'string') return null;
  try {
    const u = User.fromStorageString(value);
    const ok =
      typeof u.access_token === 'string' &&
      u.access_token !== '' &&
      typeof u.expires_at === 'number' &&
      (u.refresh_token === undefined || typeof u.refresh_token === 'string') &&
      typeof u.profile?.sub === 'string';
    return ok ? u : null;
  } catch {
    return null;
  }
}

/** The event of a received message, or null when it is malformed. */
export function parseSessionMessage(data: unknown): SessionEvent | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, user } = data as { type?: unknown; user?: unknown };
  if (type === 'signed_out') return { type };
  if (type !== 'refreshed') return null;
  const parsed = parseUser(user);
  return parsed && { type, user: parsed };
}

/**
 * Opens the channel; a tab never receives its own messages. Without BroadcastChannel (old browsers)
 * nothing is sent or received and only the `storage` event keeps the tabs in step.
 */
export function openSessionChannel(onEvent: (event: SessionEvent) => void): SessionChannel {
  let channel: BroadcastChannel;
  try {
    channel = new BroadcastChannel(SESSION_CHANNEL);
  } catch {
    return { post: () => {}, close: () => {} };
  }
  channel.onmessage = (e: MessageEvent<unknown>) => {
    const event = parseSessionMessage(e.data);
    if (event) onEvent(event);
  };
  return {
    post: (message) => channel.postMessage(message),
    close: () => channel.close(),
  };
}
