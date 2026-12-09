// R32-D premium fixture screen + lint-fix regressions.
// Fixture arithmetic/labels are data-checked; rendering proof is the
// axe/screenshot probe in run32-d-lint-premium. Premium stays BLOCK
// until real-data human-eye — these tests only guard honesty + density.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { canViewStaffRoute } from "../src/lib/roles.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const fixture = JSON.parse(src("lib/premium-fixture.json"));

test("fixture: density, arithmetic, GST splits, null retainer", () => {
  assert.equal(fixture.clients.length, 6);
  assert.equal(fixture.invoices.length, 8);
  for (const i of fixture.invoices) {
    assert.equal(i.base + i.tax, i.total, i.id);
    assert.equal(i.gst.cgst + i.gst.sgst + i.gst.igst, i.tax, i.id);
  }
  const sum = (s) =>
    fixture.invoices.filter((i) => i.status === s).reduce((a, i) => a + i.total, 0);
  assert.equal(sum("paid"), 418605);
  assert.equal(sum("pending"), 374650);
  assert.equal(sum("overdue"), 153400);
  const orchid = fixture.clients.find((c) => c.id === "fx-orchid-interiors");
  assert.equal(orchid.retainerTotal, null);
  assert.match(fixture._meta.label, /DEMO FIXTURE/);
  // No identical amount+status+due rows (R30 Devil identical-rows failure).
  const keys = fixture.invoices.map((i) => `${i.total}|${i.status}|${i.dueDate}`);
  assert.equal(new Set(keys).size, keys.length);
  for (const a of fixture.approvals) assert.notEqual(a.maker, a.approver, a.id);
});

test("screen: labelled fixture, auto-off with real API, no fake red/live", () => {
  const screen = src("components/premium/PremiumFixtureScreen.tsx");
  assert.match(screen, /Fixture \/ demo data — not live, not real clients/);
  assert.match(screen, /premium stays blocked/);
  assert.match(screen, /Retainer not set — contract pending/);
  assert.doesNotMatch(screen, /pill-overdue|pill-danger|Live data/);
  const lib = src("lib/premium-fixture.ts");
  assert.match(lib, /!process\.env\.NEXT_PUBLIC_API_BASE_URL/);
  assert.match(src("app/premium-fixture/page.tsx"), /activeRoute="premium-fixture"/);
});

test("staff gate: premium-fixture refused for client/team", () => {
  assert.equal(canViewStaffRoute("client", "premium-fixture"), false);
  assert.equal(canViewStaffRoute("team", "premium-fixture"), false);
  assert.equal(canViewStaffRoute("super_admin", "premium-fixture"), true);
});

test("RouteShell lint fixes: external-store role, Link, router.push", () => {
  const shell = src("components/shell/RouteShell.tsx");
  assert.match(shell, /useSyncExternalStore\(/);
  assert.doesNotMatch(shell, /setRole\(readStoredRole/);
  assert.doesNotMatch(shell, /window\.location\.assign/);
  assert.doesNotMatch(shell, /<a className="mh-back-link"/);
  assert.match(shell, /router\.push/);
});
