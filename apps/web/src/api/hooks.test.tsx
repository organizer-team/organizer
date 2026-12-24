import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AppProviders, createQueryClient } from '../App.tsx';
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

type Prefs = typeof sampleMe.preferences;
type Change = Partial<Prefs>;

/** A server whose PATCH answers wait for `ok(i)` / `fail(i)`; `getMe` can be held back too. */
function slowServer() {
  const server = { prefs: { ...sampleMe.preferences } };
  const calls: { body: Change; ok: () => void; fail: () => void }[] = [];
  const updateMe = (body: { preferences?: Change }) =>
    new Promise<typeof sampleMe>((resolve, reject) => {
      calls.push({
        body: body.preferences ?? {},
        ok: () => {
          server.prefs = { ...server.prefs, ...body.preferences };
          resolve({ ...sampleMe, preferences: server.prefs });
        },
        fail: () => reject(new Error('boom')),
      });
    });
  return { server, calls, updateMe };
}

describe('overlapping and early preference changes', () => {
  const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));

  function setup(qc = seededQueryClient(), getMe?: () => Promise<typeof sampleMe>) {
    const s = slowServer();
    const api = fakeApi({
      updateMe: s.updateMe,
      getMe: getMe ?? (async () => ({ ...sampleMe, preferences: s.server.prefs })),
    });
    const { Wrapper } = wrapper(api, qc);
    const { result } = renderHook(() => ({ me: useMe(), update: useUpdateMe() }), {
      wrapper: Wrapper,
    });
    const change = (preferences: Change) =>
      act(() => result.current.update.mutate({ preferences }));
    /** Shown = the cached Me and the first-paint cache, which must agree. */
    const shown = () => {
      const me = qc.getQueryData<typeof sampleMe>(meKey)?.preferences;
      const cache = {
        theme: localStorage.getItem(THEME_KEY),
        style: localStorage.getItem(STYLE_KEY),
      };
      if (me) expect(cache).toEqual({ theme: me.theme, style: me.style });
      return cache;
    };
    return { ...s, qc, result, change, shown };
  }

  it('sends the changes one after another, shows each at once; success of the first keeps the second', async () => {
    const t = setup();
    t.change({ theme: 'light' });
    t.change({ theme: 'dark' });
    expect(t.shown().theme).toBe('dark');
    await settle();
    expect(t.calls.map((c) => c.body)).toEqual([{ theme: 'light' }]);
    t.calls[0]!.ok();
    await settle();
    expect(t.shown().theme).toBe('dark');
    expect(t.calls[1]?.body).toEqual({ theme: 'dark' });
    t.calls[1]!.ok();
    await settle();
    expect(t.shown().theme).toBe('dark');
    expect(t.server.prefs.theme).toBe('dark');
  });

  it.each([
    ['first fails, second succeeds', false, true, 'dark'],
    ['first succeeds, second fails', true, false, 'light'],
    ['both fail', false, false, 'system'],
  ])('same key: %s', async (_name, first, second, expected) => {
    const t = setup();
    t.change({ theme: 'light' });
    t.change({ theme: 'dark' });
    await settle();
    t.calls[0]![first ? 'ok' : 'fail']();
    await settle();
    expect(t.shown().theme).toBe('dark');
    t.calls[1]![second ? 'ok' : 'fail']();
    await settle();
    expect(t.shown().theme).toBe(expected);
    expect(t.result.current.update.isError).toBe(!second);
  });

  it('different keys: a failure rolls back only its own', async () => {
    const t = setup();
    t.change({ theme: 'dark' });
    t.change({ style: 'vivid' });
    await settle();
    t.calls[0]!.fail();
    await settle();
    expect(t.shown()).toEqual({ theme: 'system', style: 'vivid' });
    t.calls[1]!.ok();
    await settle();
    expect(t.shown()).toEqual({ theme: 'system', style: 'vivid' });
  });

  it('Me not loaded: a failure restores the values shown before; Me then loads', async () => {
    localStorage.setItem(THEME_KEY, 'light');
    localStorage.setItem(STYLE_KEY, 'vivid');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const loaded: Prefs = { ...sampleMe.preferences, theme: 'light', style: 'vivid' };
    const t = setup(createQueryClient(), async () => {
      await gate;
      return { ...sampleMe, preferences: loaded };
    });
    t.change({ theme: 'dark' });
    t.change({ style: 'calm' });
    expect(t.shown()).toEqual({ theme: 'dark', style: 'calm' });
    await settle();
    t.calls[0]!.fail();
    await settle();
    expect(t.shown()).toEqual({ theme: 'light', style: 'calm' });
    t.calls[1]!.fail();
    await settle();
    expect(t.shown()).toEqual({ theme: 'light', style: 'vivid' });
    expect(t.result.current.me.data).toBeUndefined();
    release();
    await waitFor(() => expect(t.result.current.me.data?.preferences).toEqual(loaded));
    expect(t.shown()).toEqual({ theme: 'light', style: 'vivid' });
  });

  it('a GET answered while a change is pending does not hide it', async () => {
    const t = setup(createQueryClient());
    t.change({ theme: 'dark' });
    await waitFor(() => expect(t.result.current.me.data).toBeDefined());
    await settle();
    expect(t.shown().theme).toBe('dark');
    t.calls[0]!.fail();
    await settle();
    expect(t.shown().theme).toBe('system');
  });

  it('a GET from before a PATCH succeeded is asked again', async () => {
    const answers: ((me: typeof sampleMe) => void)[] = [];
    const t = setup(createQueryClient(), () => new Promise((r) => answers.push(r)));
    t.change({ theme: 'dark' });
    await settle();
    t.calls[0]!.ok();
    await settle();
    answers[0]!(sampleMe); // still `system`: read before the PATCH
    await settle();
    expect(t.shown().theme).toBe('dark');
    answers[1]!({ ...sampleMe, preferences: t.server.prefs });
    await settle();
    expect(t.shown().theme).toBe('dark');
    expect(t.qc.isFetching()).toBe(0);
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
