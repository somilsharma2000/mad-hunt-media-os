// R35-E premium fixture polish: separate blocks, calm banner, casing.
// Rendering proof is the screenshot/axe probe in run35-e-premium.
// Premium stays BLOCK until real-data human-eye.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const screen = readFileSync(
  new URL("../src/components/premium/PremiumFixtureScreen.tsx", import.meta.url),
  "utf8",
);

test("money and work KPIs are separate blocks, tickets/tasks separate cards", () => {
  assert.match(screen, /Money · fixture/);
  assert.match(screen, /Work waiting · fixture/);
  assert.match(screen, /aria-label="Fixture tickets"/);
  assert.match(screen, /aria-label="Fixture tasks"/);
  assert.doesNotMatch(screen, /Tickets &amp; tasks/);
});

test("banner calm paper + maroon rule, honesty labelling retained", () => {
  assert.doesNotMatch(screen, /background: "var\(--rose\)"/);
  assert.match(screen, /borderLeft: "4px solid var\(--maroon\)"/);
  assert.match(screen, /Fixture \/ demo data — not live, not real clients/);
  assert.doesNotMatch(screen, /pill-overdue|pill-danger|Live data/);
});

test("statuses title-cased, paise two digits, GST stacked", () => {
  for (const label of ['"In progress"', '"In review"', '"To do"', '"Open"']) {
    assert.match(screen, new RegExp(label));
  }
  assert.doesNotMatch(screen, /status\.replace\("_", " "\)/);
  assert.match(screen, /minimumFractionDigits: 2/);
  assert.match(screen, /\+ SGST \{fmtExact\(gst\.sgst\)\}/);
});
