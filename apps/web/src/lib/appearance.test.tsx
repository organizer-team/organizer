import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMatchMedia } from '../test-media.ts';
import { STYLE_KEY, THEME_KEY, useAppearance, useApplyAppearance } from './appearance.ts';

const html = document.documentElement;

afterEach(() => {
  vi.unstubAllGlobals();
  html.removeAttribute('data-theme');
  html.removeAttribute('data-style');
});

describe('useAppearance', () => {
  it('defaults to System and Calm', () => {
    mockMatchMedia({ dark: false });
    const { result } = renderHook(() => useAppearance());
    expect(result.current.theme).toBe('system');
    expect(result.current.style).toBe('calm');
    expect(result.current.resolvedTheme).toBe('light');
  });

  it('stores the theme and style and sets the html attributes', () => {
    mockMatchMedia();
    const { result } = renderHook(() => {
      useApplyAppearance();
      return useAppearance();
    });
    act(() => result.current.setTheme('dark'));
    act(() => result.current.setStyle('vivid'));
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(localStorage.getItem(STYLE_KEY)).toBe('vivid');
    expect(html.getAttribute('data-theme')).toBe('dark');
    expect(html.getAttribute('data-style')).toBe('vivid');
    expect(result.current.resolvedTheme).toBe('dark');
  });

  it('keeps the style when the theme changes', () => {
    mockMatchMedia();
    localStorage.setItem(STYLE_KEY, 'vivid');
    const { result } = renderHook(() => useAppearance());
    act(() => result.current.setTheme('light'));
    expect(result.current.style).toBe('vivid');
  });

  it('System follows prefers-color-scheme changes live', () => {
    const media = mockMatchMedia({ dark: false });
    const { result } = renderHook(() => {
      useApplyAppearance();
      return useAppearance();
    });
    expect(html.getAttribute('data-theme')).toBe('light');
    act(() => media.set({ dark: true }));
    expect(result.current.resolvedTheme).toBe('dark');
    expect(html.getAttribute('data-theme')).toBe('dark');
  });

  it('an explicit theme ignores the system setting', () => {
    const media = mockMatchMedia({ dark: false });
    localStorage.setItem(THEME_KEY, 'light');
    const { result } = renderHook(() => useAppearance());
    act(() => media.set({ dark: true }));
    expect(result.current.resolvedTheme).toBe('light');
  });

  it('shares one state between components', () => {
    mockMatchMedia();
    const a = renderHook(() => useAppearance());
    const b = renderHook(() => useAppearance());
    act(() => a.result.current.setStyle('vivid'));
    expect(b.result.current.style).toBe('vivid');
  });
});
