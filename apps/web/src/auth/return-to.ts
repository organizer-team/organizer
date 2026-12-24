/**
 * The return target (ON-05): the full URL (path, search, hash) of a protected route opened while
 * signed out; the callback opens it after sign-in. localStorage, so a callback that lands in
 * another tab still finds it.
 */
export const RETURN_TO_KEY = 'organizer.returnTo';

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
    localStorage.setItem(RETURN_TO_KEY, safeReturnTo(target));
  } catch {
    // storage unavailable: the app opens `/` after sign-in
  }
}

/** The stored target (sanitised), or `/`; `clear` removes it. */
export function takeReturnTo({ clear = true }: { clear?: boolean } = {}): string {
  let value: string | null = null;
  try {
    value = localStorage.getItem(RETURN_TO_KEY);
    if (clear) localStorage.removeItem(RETURN_TO_KEY);
  } catch {
    // storage unavailable
  }
  return safeReturnTo(value);
}
