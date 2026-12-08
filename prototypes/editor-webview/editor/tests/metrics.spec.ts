// Cold-load measurements of the built bundle (fresh context = empty cache). Printed and attached to the report.
import { test } from "@playwright/test";
import { editorUrl, uniqueDoc } from "./helpers";

for (const cpu of [1, 4]) {
  test(`metrics: cold load, CPU slowdown x${cpu}`, async ({ browser, browserName }, info) => {
    test.skip(cpu > 1 && !info.project.use.isMobile, "CPU throttling only on mobile projects");
    test.skip(
      cpu > 1 && browserName !== "chromium",
      "CPU throttling uses the Chrome DevTools Protocol (Emulation.setCPUThrottlingRate): Chromium only; WebKit is measured at x1",
    );
    const runs: { domContentLoaded: number; editorVisible: number; connected: number }[] = [];
    for (let i = 0; i < 3; i++) {
      const u = info.project.use;
      const ctx = await browser.newContext({ viewport: u.viewport, userAgent: u.userAgent, isMobile: u.isMobile, hasTouch: u.hasTouch, deviceScaleFactor: u.deviceScaleFactor });
      const page = await ctx.newPage();
      if (cpu > 1) {
        const cdp = await ctx.newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
      }
      const t0 = Date.now();
      await page.goto(editorUrl({ doc: uniqueDoc(info, "metrics"), token: "editor:m" }), { waitUntil: "commit" });
      await page.locator(".bn-editor").waitFor();
      const editorVisible = Date.now() - t0;
      await page.waitForFunction(() => window.__editorOutbox?.some((m) => m.type === "connection" && m.status === "connected"));
      const connected = Date.now() - t0;
      const domContentLoaded = await page.evaluate(() => {
        const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
        return Math.round(n.domContentLoadedEventEnd);
      });
      runs.push({ domContentLoaded, editorVisible, connected });
      await ctx.close();
    }
    const median = (k: keyof (typeof runs)[0]) => runs.map((r) => r[k]).sort((a, b) => a - b)[1];
    const line = `[metrics] ${info.project.name} cpu x${cpu}: median of 3 cold loads: DOMContentLoaded ${median("domContentLoaded")} ms, editor visible ${median("editorVisible")} ms, connected ${median("connected")} ms; runs ${JSON.stringify(runs)}`;
    console.log(line);
    info.annotations.push({ type: "metrics", description: line });
  });
}
