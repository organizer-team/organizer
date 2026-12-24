/**
 * The return target (ON-05): the full URL (path, search, hash) of a protected route opened while
 * signed out; the callback opens it after sign-in. localStorage, so a callback that lands in
 * another tab still finds it. Stored as JSON with the save time and valid for less than
 * `RETURN_TO_MAX_AGE_MS`, so a link opened long ago (also an invite) does not surprise a later sign-in.
 */
export const RETURN_TO_KEY = 'organizer.returnTo';

/** A stored target this old (1 hour) is ignored. */
export const RETURN_TO_MAX_AGE_MS = 60 * 60 * 1000;

/** Routes that must never be a return target (they would loop). */
const PUBLIC_PREFIXES = ['/signin', '/auth/callback'];

/**
 * `value` when it is a same-origin relative path (`/…`, not `//…` or `/\…`, no scheme, no control
 * characters) and not the sign-in or callback route; otherwise `/`.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (typeof value !== 'string' || value === '') return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return '/';
  let url: URL;
  try {
    url = new URL(value, 'http://same.invalid');
  } catch {
    return '/';
  }
  if (url.origin !== 'http://same.invalid') return '/';
  if (PUBLIC_PREFIXES.some((p) => url.pathname === p || url.pathname.startsWith(`${p}/`)))
    return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

export function saveReturnTo(target: string): void {
  try {
    const entry = { target: safeReturnTo(target), savedAt: Date.now() };
    localStorage.setItem(RETURN_TO_KEY, JSON.stringify(entry));
  } catch {
    // storage unavailable: the app opens `/` after sign-in
  }
}

/** The target of a stored entry, or null when it is malformed, expired or from the future. */
function readEntry(value: string | null): string | null {
  if (value === null) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(value);
  } catch {
    return null;
  }
  if (typeof entry !== 'object' || entry === null) return null;
  const { target, savedAt } = entry as { target?: unknown; savedAt?: unknown };
  if (typeof target !== 'string' || typeof savedAt !== 'number') return null;
  const age = Date.now() - savedAt;
  return age >= 0 && age < RETURN_TO_MAX_AGE_MS ? target : null;
}

/** Reads and removes the stored target (sanitised); `/` without a valid one. */
export function takeReturnTo(): string {
  let value: string | null = null;
  try {
    value = localStorage.getItem(RETURN_TO_KEY);
    localStorage.removeItem(RETURN_TO_KEY);
  } catch {
    // storage unavailable
  }
  return safeReturnTo(readEntry(value));
}
