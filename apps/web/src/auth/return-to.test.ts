import { describe, expect, it } from 'vitest';
import { RETURN_TO_KEY, safeReturnTo, saveReturnTo, takeReturnTo } from './return-to.ts';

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
    expect(localStorage.getItem(RETURN_TO_KEY)).toBe('/s/1/tasks?a=b');
    expect(takeReturnTo()).toBe('/s/1/tasks?a=b');
    expect(takeReturnTo()).toBe('/');
  });

  it('sanitises a tampered stored value', () => {
    localStorage.setItem(RETURN_TO_KEY, 'https://evil.example/');
    expect(takeReturnTo()).toBe('/');
  });
});
