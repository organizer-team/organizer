// The event panel's Duration field (2026-12-30, decision 3): presets, labels and the end it sets.
// Labels keep a value on one line (no-break spaces inside, decision 4): "1 h 30", "6 h 45", "3 days".

import { NBSP as NB, nb } from './format.ts';

/** Timed presets in minutes: 15 min … 4 h. */
export const MINUTE_PRESETS = [15, 30, 45, 60, 90, 120, 180, 240] as const;
/** All-day presets in days. */
export const DAY_PRESETS = [1, 2, 3, 4, 5, 7, 14] as const;

// "min" and "h" stay the mockups' abbreviations: Intl.NumberFormat's unit styles give "1 hr" /
// "1h" (en) and cannot write the compound "6 h 45"; Intl.DurationFormat is not in every supported
// browser yet. The numbers and the day unit are localised.
const number = (n: number) => new Intl.NumberFormat(undefined).format(n);

/** A length in minutes: "15 min", "1 h", "1 h 30", "6 h 45" (numbers in the device locale). */
export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${number(minutes)}${NB}min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${number(h)}${NB}h` : `${number(h)}${NB}h${NB}${String(m).padStart(2, '0')}`;
}

/** A length in days in the device locale: "1 day", "3 days". */
export function formatDays(days: number): string {
  let text: string;
  try {
    text = new Intl.NumberFormat(undefined, {
      style: 'unit',
      unit: 'day',
      unitDisplay: 'long',
    }).format(days);
  } catch {
    text = `${days} ${days === 1 ? 'day' : 'days'}`;
  }
  return nb(text);
}
