// Shared `test` for every spec. Adds the project option `maxTouchPoints`: when set, every context of the project
// (the built-in `context` fixture and contexts made by `newProjectContext`) gets an init script that makes
// `navigator.maxTouchPoints` report that value before any page script runs.
// Why: Playwright's WebKit touch emulation (`hasTouch`) enables touch events and `(pointer: coarse)` but leaves
// `navigator.maxTouchPoints` at 0, while a real iPhone reports 5. BlockNote 0.57.1 `isTouchDevice()` needs
// `maxTouchPoints > 0` and `(pointer: coarse)`, so without the override `webkit-iphone` would run BlockNote's
// desktop path. See README "Known issues and workarounds".
import { test as base } from "@playwright/test";
import { addTouchPointsOverride } from "./helpers";

export type TouchOptions = {
  /** Value `navigator.maxTouchPoints` reports in every context of the project; undefined = the engine's own. */
  maxTouchPoints: number | undefined;
};

export const test = base.extend<TouchOptions>({
  maxTouchPoints: [undefined, { option: true }],
  context: async ({ context, maxTouchPoints }, use) => {
    await addTouchPointsOverride(context, maxTouchPoints);
    await use(context);
  },
});

export { expect } from "@playwright/test";
