import { defineConfig, devices } from "@playwright/test";

// All projects run on Chromium (build 1243, Playwright 1.63.0). WebKit is NOT installed/tested (disk budget):
// the iPhone project is Chromium with the iPhone 15 viewport, touch and user agent, not real WebKit.
export default defineConfig({
  testDir: "tests",
  globalSetup: "./tests/global-setup.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 3,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  projects: [
    { name: "desktop-chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "iphone-15-chromium", use: { ...devices["iPhone 15"], browserName: "chromium" } },
    { name: "pixel-7", use: { ...devices["Pixel 7"] } },
  ],
});
