/** The device's IANA zone (sent as `tz`). */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

/** Today's local date `YYYY-MM-DD`. */
export function todayLocal(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** `2027-03-04` → "Mar 4" (the year added when it is not this year). */
export function formatDate(date: string, now = new Date()): string {
  const [y, m, d] = date.split('-').map(Number);
  const value = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
  return value.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    ...(value.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
}
