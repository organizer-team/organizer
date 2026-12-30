// One rule for every rendered date, time and duration (2026-12-30, decision 4): a value never
// breaks inside ("11:00 AM", "30 Dec", "30 Dec 2026", "6 h 45": no-break spaces inside); a range may
// break only around its dash ("11:00 AM – 4:15 PM": normal spaces around the dash). Every date and
// time formatter of the web (`lib/dates.ts`, `lib/time.ts`, `lib/duration.ts`, the Agenda's, the
// Inbox's, the panels' stamps) returns its value through `nb`, ranges through `formatRange`.

export const NBSP = '\u00a0';

/** The value with every space inside it (also thin and narrow ones) made a no-break space. */
export function nb(value: string): string {
  return value.replace(/[ \u2009\u202f]/g, NBSP);
}

/** "a – b": each side kept on one line, a line may break only around the dash. */
export function formatRange(from: string, to: string): string {
  return `${nb(from)} – ${nb(to)}`;
}

/**
 * An accessible name (`aria-label`) built from formatted values: normal spaces, as spoken (an
 * `aria-label` is never laid out, so it has nothing to break; names stay easy to match).
 */
export function plain(label: string): string {
  return label.replace(/\u00a0/g, ' ');
}
