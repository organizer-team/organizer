import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/brygada-1918/500.css';
import '@fontsource/brygada-1918/600.css';
import '../src/styles.css';
import type { Preview } from '@storybook/react-vite';
import { useEffect } from 'react';
import { AppProviders } from '../src/App.tsx';
import {
  applyAppearance,
  type ResolvedTheme,
  type StylePreference,
} from '../src/lib/appearance.ts';

const preview: Preview = {
  globalTypes: {
    theme: {
      description: 'Theme',
      toolbar: {
        title: 'Theme',
        icon: 'circlehollow',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
    style: {
      description: 'Style',
      toolbar: {
        title: 'Style',
        icon: 'paintbrush',
        items: [
          { value: 'calm', title: 'Calm' },
          { value: 'vivid', title: 'Vivid' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: {
    theme: 'light',
    style: 'calm',
    viewport: { value: undefined, isRotated: false },
  },
  parameters: {
    layout: 'fullscreen',
    // Every story is checked with axe; violations fail `pnpm --filter @organizer/web test-storybook`.
    // `region` is off: isolated components are not inside page landmarks in a story.
    a11y: { test: 'error', config: { rules: [{ id: 'region', enabled: false }] } },
    viewport: {
      options: {
        w1440: { name: 'Desktop 1440', styles: { width: '1440px', height: '900px' } },
        w960: { name: 'Tablet 960', styles: { width: '960px', height: '800px' } },
        w720: { name: 'Narrow 720', styles: { width: '720px', height: '900px' } },
        w390: { name: 'Phone 390', styles: { width: '390px', height: '844px' } },
      },
    },
  },
  decorators: [
    (Story, context) => {
      const theme = context.globals.theme as ResolvedTheme;
      const style = context.globals.style as StylePreference;
      // Applied during render as well as in the effect so the very first paint (and the a11y check
      // that runs right after it) already uses the chosen theme and style.
      useEffect(() => applyAppearance(theme, style), [theme, style]);
      applyAppearance(theme, style);
      return (
        <AppProviders>
          <Story />
        </AppProviders>
      );
    },
  ],
};

export default preview;
