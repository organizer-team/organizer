import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('config.appVersion', () => {
  it('is dev when __APP_VERSION__ is not defined (tests, Storybook)', async () => {
    const { config } = await import('./config.ts');
    expect(config.appVersion).toBe('dev');
  });

  it('comes from __APP_VERSION__ (vite define) when set', async () => {
    vi.stubGlobal('__APP_VERSION__', '0123abc');
    vi.resetModules();
    const { config } = await import('./config.ts');
    expect(config.appVersion).toBe('0123abc');
  });
});
