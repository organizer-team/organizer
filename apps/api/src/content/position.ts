import { generateKeyBetween } from 'fractional-indexing';

/** Base-62 digits of the fractional-indexing default alphabet, in byte (collate "C") order. */
const KEY_CHARS = /^[0-9A-Za-z]{2,128}$/;

/**
 * True if `key` is a valid fractional-index order key (the `fractional-indexing` format,
 * base-62, at most 128 characters). Positions sort lexicographically by byte (collate "C").
 */
export function isValidPosition(key: string): boolean {
  if (!KEY_CHARS.test(key)) return false;
  try {
    // Validates the key's integer part and rejects a trailing zero digit.
    generateKeyBetween(key, null);
    return true;
  } catch {
    return false;
  }
}

/** The order key after `last` (or the first key, `a0`, when there is no sibling). */
export function positionAfter(last: string | null): string {
  return generateKeyBetween(last, null);
}
