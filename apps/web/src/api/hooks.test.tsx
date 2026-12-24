import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders } from '../App.tsx';
import { fakeApi, sampleMe, sampleSpaces, seededQueryClient } from '../fixtures.ts';
import { STYLE_KEY, THEME_KEY } from '../lib/appearance.ts';
import { meKey, sortSpaces, useMe, useUpdateMe } from './hooks.ts';

function wrapper(api = fakeApi(), qc = seededQueryClient()) {
  return {
    qc,
    Wrapper: ({ children }: { children: ReactNode }) => (
      <AppProviders api={api} queryClient={qc}>
        {children}
      </AppProviders>
    ),
  };
}

describe('Theme and Style from /api/me', () => {
  it('writes the preferences of /api/me to the first-paint cache', async () => {
    const api = fakeApi({
      getMe: async () => ({
        ...sampleMe,
        preferences: { ...sampleMe.preferences, theme: 'dark', style: 'vivid' },
      }),
    });
    const { Wrapper } = wrapper(api, seededQueryClient());
    const { result } = renderHook(() => useMe(), { wrapper: Wrapper });
    await waitFor(() => expect(result.current.data?.preferences.theme).toBe('dark'));
    await waitFor(() => expect(localStorage.getItem(THEME_KEY)).toBe('dark'));
    expect(localStorage.getItem(STYLE_KEY)).toBe('vivid');
  });

  it('PATCH: optimistic update of Me and the cache, kept on success', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const updateMe = vi.fn(async () => {
      await gate;
      return { ...sampleMe, preferences: { ...sampleMe.preferences, theme: 'dark' as const } };
    });
    const { Wrapper, qc } = wrapper(fakeApi({ updateMe }));
    const { result } = renderHook(() => useUpdateMe(), { wrapper: Wrapper });
    act(() => result.current.mutate({ preferences: { theme: 'dark' } }));
    await waitFor(() => expect(localStorage.getItem(THEME_KEY)).toBe('dark'));
    expect(qc.getQueryData<typeof sampleMe>(meKey)?.preferences.theme).toBe('dark');
    release();
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(updateMe).toHaveBeenCalledWith({ preferences: { theme: 'dark' } });
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
  });

  it('PATCH failure rolls back Me and the cache', async () => {
    localStorage.setItem(STYLE_KEY, 'calm');
    const updateMe = vi.fn(async () => {
      throw new Error('boom');
    });
    const { Wrapper, qc } = wrapper(fakeApi({ updateMe }));
    const { result } = renderHook(() => useUpdateMe(), { wrapper: Wrapper });
    act(() => result.current.mutate({ preferences: { style: 'vivid' } }));
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(qc.getQueryData<typeof sampleMe>(meKey)?.preferences.style).toBe('calm');
    expect(localStorage.getItem(STYLE_KEY)).toBe('calm');
  });
});

describe('sortSpaces', () => {
  it('personal first, then alphabetical', () => {
    const shuffled = [sampleSpaces[3]!, sampleSpaces[1]!, sampleSpaces[0]!, sampleSpaces[2]!];
    expect(sortSpaces(shuffled).map((s) => s.name)).toEqual([
      'Personal',
      'Book club',
      'Family',
      'Work',
    ]);
  });
});
