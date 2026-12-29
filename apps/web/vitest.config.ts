import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// Unit tests (jsdom, no browser). Storybook a11y checks: vitest.storybook.config.ts; e2e: Playwright.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['./src/test-setup.ts'],
    // room for the 5 s condition waits of test-setup.ts on a loaded runner; no retries: a test
    // that passes only on a second try is a failure to fix
    testTimeout: 20_000,
    retry: 0,
  },
});
