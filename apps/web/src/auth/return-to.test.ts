import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RETURN_TO_KEY,
  RETURN_TO_MAX_AGE_MS,
  safeReturnTo,
  saveReturnTo,
  takeReturnTo,
} from './return-to.ts';

afterEach(() => vi.useRealTimers());

describe('return target', () => {
  it('keeps path, search and hash of a relative URL', () => {
    expect(safeReturnTo('/s/abc/inbox?x=1#top')).toBe('/s/abc/inbox?x=1#top');
    expect(safeReturnTo('/invite/tok_123')).toBe('/invite/tok_123');
  });

  it('rejects absolute, protocol-relative and odd URLs', () => {
    for (const bad of [
      'https://evil.example/x',
      '//evil.example/x',
      '/\\evil.example',
      'javascript:alert(1)',
      'evil',
      '',
      null,
      undefined,
      '/s/x\n',
    ]) {
      expect(safeReturnTo(bad)).toBe('/');
    }
  });

  it('never returns to the sign-in or callback route', () => {
    expect(safeReturnTo('/signin')).toBe('/');
    expect(safeReturnTo('/auth/callback?code=1')).toBe('/');
  });

  it('stores, reads once and clears', () => {
    saveReturnTo('/s/1/tasks?a=b');
    expect(takeReturnTo()).toBe('/s/1/tasks?a=b');
    expect(localStorage.getItem(RETURN_TO_KEY)).toBeNull();
    expect(takeReturnTo()).toBe('/');
  });

  it.each([
    ['/s/1/tasks', 'just under 1 hour', RETURN_TO_MAX_AGE_MS - 1, '/s/1/tasks'],
    ['/s/1/tasks', 'exactly 1 hour', RETURN_TO_MAX_AGE_MS, '/'],
    ['/invite/tok_123', 'just under 1 hour', RETURN_TO_MAX_AGE_MS - 1, '/invite/tok_123'],
    ['/invite/tok_123', 'exactly 1 hour', RETURN_TO_MAX_AGE_MS, '/'],
    ['/s/1/tasks', 'saved in the future', -1, '/'],
  ])('%s, %s', (target, _name, age, expected) => {
    expect(RETURN_TO_MAX_AGE_MS).toBe(3_600_000);
    vi.useFakeTimers({ now: 1_800_000_000_000 });
    saveReturnTo(target);
    vi.setSystemTime(1_800_000_000_000 + age);
    expect(takeReturnTo()).toBe(expected);
    expect(localStorage.getItem(RETURN_TO_KEY)).toBeNull();
  });

  it('ignores and removes malformed and old-format values', () => {
    const now = Date.now();
    for (const bad of [
      '/s/1/tasks',
      '"/s/1/tasks"',
      'null',
      '{}',
      '{"target":"/s/1"}',
      JSON.stringify({ target: '/s/1', savedAt: String(now) }),
      JSON.stringify({ target: 1, savedAt: now }),
    ]) {
      localStorage.setItem(RETURN_TO_KEY, bad);
      expect(takeReturnTo(), bad).toBe('/');
      expect(localStorage.getItem(RETURN_TO_KEY)).toBeNull();
    }
  });

  it('sanitises a tampered stored target', () => {
    const entry = { target: 'https://evil.example/', savedAt: Date.now() };
    localStorage.setItem(RETURN_TO_KEY, JSON.stringify(entry));
    expect(takeReturnTo()).toBe('/');
  });
});
