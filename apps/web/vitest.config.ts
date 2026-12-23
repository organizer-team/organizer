import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit tests (jsdom, no browser). Storybook a11y checks: vitest.storybook.config.ts; e2e: Playwright.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
  },
});
