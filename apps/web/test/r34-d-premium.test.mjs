// R34-D premium fixture human-eye fixes: calm pills, casing, alignment.
// Rendering proof is the screenshot/axe probe in run34-d-premium.
// Premium stays BLOCK until real-data human-eye.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const screen = readFileSync(
  new URL("../src/components/premium/PremiumFixtureScreen.tsx", import.meta.url),
  "utf8",
);

test("pending/waiting are neutral, never rose urgency", () => {
  assert.doesNotMatch(screen, /pill-info/);
  assert.match(screen, /pill-neutral">Pending/);
  assert.match(screen, /"Waiting"/);
});

test("status pills title-cased consistently", () => {
  for (const label of ['"Active"', '"Paused"', '"Setup pending"', '"Approved"', '"Changes requested"']) {
    assert.match(screen, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
});

test("fixture labelling retained after KPI label tidy", () => {
  assert.match(screen, /Fixture \/ demo data — not live, not real clients/);
  assert.match(screen, /3 paid · fixture/);
  assert.doesNotMatch(screen, /pill-overdue|pill-danger|Live data/);
});
