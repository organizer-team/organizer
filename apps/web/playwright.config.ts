import { defineConfig, devices } from '@playwright/test';

const port = 4173;

export default defineConfig({
  testDir: 'e2e',
  // visual snapshots (e2e/visual.spec.ts): one name for every platform, generated on Linux Chromium (CI)
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFilePath}/{arg}{ext}',
  forbidOnly: !!process.env.CI,
  // CI retries a failed test once only to record its trace ('on-first-retry'); a test that passes
  // only on the retry is flaky and fails the run (failOnFlakyTests): fix the race, never re-run it
  retries: process.env.CI ? 1 : 0,
  failOnFlakyTests: !!process.env.CI,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${port}`,
    trace: 'on-first-retry',
    contextOptions: { reducedMotion: 'reduce' },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `vite build && vite preview --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    // never reuse: a server built without the e2e env would talk to real hosts
    reuseExistingServer: false,
    timeout: 120_000,
    // the OIDC provider and the API are mocked with page.route (e2e/mock.ts)
    env: {
      VITE_API_URL: 'https://api.e2e.test',
      VITE_OIDC_AUTHORITY: 'https://auth.e2e.test/realms/myapps',
      VITE_OIDC_CLIENT_ID: 'organizer',
      // the in-process collab relay of e2e/documents.spec.ts (e2e/collab-relay.ts, RELAY_PORT)
      VITE_COLLAB_URL: 'ws://127.0.0.1:4190',
    },
  },
});
