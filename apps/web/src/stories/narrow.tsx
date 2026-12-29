import type { StoryObj } from '@storybook/react-vite';
import { WIDE_LIST_QUERY } from '../lib/breakpoint.ts';

/**
 * A narrow (390 px) screen for stories (2026-12-29). The story runner does not resize the window,
 * so `matchMedia` answers "narrow" for the breakpoint query (restored after the story) and the
 * screen is 390 px wide.
 */
export const narrowScreen: Partial<StoryObj> = {
  globals: { viewport: { value: 'w390', isRotated: false } },
  beforeEach: () => {
    const original = window.matchMedia;
    window.matchMedia = (query: string) => {
      const real = original.call(window, query);
      if (query !== WIDE_LIST_QUERY) return real;
      return {
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      };
    };
    return () => {
      window.matchMedia = original;
    };
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 390 }}>
        <Story />
      </div>
    ),
  ],
};
