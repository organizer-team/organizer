/**
 * The note "couldn't revoke this device's session" must survive the end-session redirect (a toast
 * would not): it waits in sessionStorage (this tab only) until the sign-in screen takes it.
 */
const KEY = 'organizer.signout-note';

export const SIGNOUT_REVOKE_FAILED =
  'Signed out. The sign-in server couldn’t be reached to end this device’s long-lived session; it ends on its own after a period without use.';

/**
 * Set by this page load: the local sign-out shows `/signin` before the end-session redirect, so that
 * screen shows the note without removing it; the page loaded after the redirect takes it.
 */
let setHere = false;

export function setSignOutNote(): void {
  setHere = true;
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    // storage unavailable: the note is lost, the sign-out is not
  }
}

/** Returns the note once (and removes it), or null. */
export function takeSignOutNote(): string | null {
  try {
    if (sessionStorage.getItem(KEY) === null) return null;
    if (!setHere) sessionStorage.removeItem(KEY);
    return SIGNOUT_REVOKE_FAILED;
  } catch {
    return null;
  }
}

/** The redirect did not happen (end-session failed): the note was shown here, drop it. */
export function clearSignOutNote(): void {
  setHere = false;
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing to clear
  }
}
