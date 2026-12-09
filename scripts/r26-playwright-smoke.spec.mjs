// R26 Playwright smoke — RENDERED suite, currently NOT-RUN: @playwright/test
// is not a dependency anywhere in this repo and no browser binary exists
// in the VM. Do not quote this file as proof. Coordinator enablement:
//   pnpm add -D @playwright/test (root) && npx playwright install chromium
//   BASE=http://127.0.0.1:3000 npx playwright test scripts/r26-playwright-smoke.spec.mjs
// Selectors are text/role based on purpose (no testids exist yet); first
// real run must be eyeballed and selectors tightened — expect failures
// that are selector drift, fix the spec, never weaken the assertions.
// @playwright/test intentionally absent until tooling setup runs (NOT-RUN);
// no import plugin is installed, so no eslint-disable for it (R28-C).
import { test, expect } from "@playwright/test";

const BASE = process.env.BASE || "http://127.0.0.1:3000";

test.describe("role gates + leak URLs (rendered)", () => {
  for (const [role, section] of [["client", "finance"], ["client", "integrations"],
    ["client", "settings"], ["team", "finance"], ["admin", "finance"]]) {
    test(`${role} cannot render ${section}`, async ({ page }) => {
      const errors = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await page.goto(`${BASE}/?role=${role}&section=${section}`);
      await page.waitForLoadState("networkidle");
      const body = await page.locator("body").innerText();
      // No money figures may render for roles without money access.
      expect(body).not.toMatch(/₹\s?[\d,]{4,}/);
      expect(errors, "console errors").toEqual([]);
    });
  }
  test("390px: no horizontal overflow on home", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/`);
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() =>
      globalThis.document.documentElement.scrollWidth -
      globalThis.document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});

test.describe("ask-send honesty", () => {
  test("ask with API unconfigured never claims sent", async ({ page }) => {
    await page.goto(`${BASE}/?role=client&section=tickets`);
    await page.waitForLoadState("networkidle");
    const ask = page.getByRole("button", { name: /ask/i }).first();
    if (await ask.count()) {
      await ask.click();
      const body = await page.locator("body").innerText();
      // Honest states only: setup-pending / not sent / disabled reason.
      expect(body).not.toMatch(/sent successfully|message sent/i);
    }
  });
});
