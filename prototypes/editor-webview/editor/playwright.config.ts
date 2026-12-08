import { defineConfig, devices } from "@playwright/test";
import type { TouchOptions } from "./tests/fixtures";

// Playwright 1.63.0. Three Chromium projects (build 1243): desktop, "iphone-15-chromium" (Chromium with the
// iPhone 15 viewport, touch and user agent, NOT real WebKit) and Pixel 7. Two WebKit projects (build 2359,
// WebKit 26.6, the engine of iOS WebViews): desktop Safari and an iPhone 15 profile with touch.
// The WebKit build needs its host libraries (`sudo npx playwright install-deps webkit`, once); see README.
// `maxTouchPoints` (tests/fixtures.ts): WebKit's touch emulation reports 0; webkit-iphone sets 5 like a real iPhone.
export default defineConfig<TouchOptions>({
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
    { name: "webkit-desktop", use: { ...devices["Desktop Safari"], browserName: "webkit" } },
    {
      name: "webkit-iphone",
      use: { ...devices["iPhone 15"], browserName: "webkit", hasTouch: true, isMobile: true, maxTouchPoints: 5 },
    },
  ],
});
