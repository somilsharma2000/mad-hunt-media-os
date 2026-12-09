// R35-A regressions: craft (24) + wiring (10) web callers.
// Parser honesty (pagination contract, NOT_CONNECTED passthrough,
// secret drop) + source checks (34 literal callers, separate blocks,
// deep links, disabled-with-reason, no fake success wording).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  craftDeepLink, parseCraftPage, parseCraftRow, parseDeletedAck,
  parseKpiTemplates, parseWiringReport,
} from "../src/lib/api/craft-wiring-contracts.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const callers = src("lib/api/craft-wiring.ts");
const panel = src("components/operations/CraftWiringPanel.tsx");

test("page parser requires server hasMore/nextOffset, never guesses", () => {
  const page = { items: [{ id: "a", title: "T", status: "DRAFT" }],
    hasMore: true, nextOffset: 50 };
  assert.equal(parseCraftPage(page).nextOffset, 50);
  assert.equal(parseCraftPage({ items: [] }), null);
  assert.equal(parseCraftPage({ items: [], hasMore: true, nextOffset: null }), null);
  assert.equal(parseCraftPage({ items: [{}], hasMore: false, nextOffset: null }), null);
});

test("row parser drops secret-shaped fields", () => {
  const row = parseCraftRow({ id: "a", title: "T", apiKey: "x", token: "y" });
  assert.equal(row.fields.apiKey, undefined);
  assert.equal(row.fields.token, undefined);
  assert.equal(parseDeletedAck({ deleted: true, id: "a" }).id, "a");
  assert.equal(parseDeletedAck({ deleted: false, id: "a" }), null);
});

test("wiring report quotes NOT_CONNECTED, never relabels", () => {
  const r = parseWiringReport({ state: "NOT_CONNECTED", sent: [],
    note: "reminders were NOT sent" });
  assert.equal(r.notConnected, true);
  assert.equal(r.headline, "NOT_CONNECTED");
  assert.equal(parseWiringReport({}), null);
  const tax = parseWiringReport({ tiers: { OVERDUE: "T1" },
    outboundProviders: "NOT_CONNECTED" });
  assert.equal(tax.notConnected, true);
});

test("kpi templates parse slots with source law", () => {
  const t = parseKpiTemplates({ items: [{ niche: "GYM_FITNESS", slots: [
    { slot: "trial_bookings", requiredSource: "form aggregate",
      allowedSourceKinds: ["FORM_AGGREGATE"], lagged: false }] }] });
  assert.equal(t[0].slots[0].allowedSourceKinds[0], "FORM_AGGREGATE");
  assert.equal(parseKpiTemplates({ items: [{ niche: "X", slots: [{}] }] }), null);
});

test("deep links are exact /operations block links", () => {
  assert.equal(
    craftDeepLink({ craftTenant: "t1", competitor: "c1" }, "craft-competitors"),
    "/operations?craftTenant=t1&competitor=c1#craft-competitors");
});

test("all 34 routes have literal method callers", () => {
  const expected = [
    ["apiGet", "/api/craft/tenants/"], ["apiPost", "/api/craft/tenants/"],
  ];
  for (const [helper, path] of expected)
    assert.ok(callers.includes(`${helper}(\`${path}`), `${helper} ${path}`);
  const count = (re) => (callers.match(re) ?? []).length;
  assert.equal(count(/apiGet\(/g), 15, "GET callers");
  assert.equal(count(/apiPost\(/g), 13, "POST callers");
  assert.equal(count(/apiPatch\(/g), 3, "PATCH callers");
  assert.equal(count(/apiDelete\(/g), 3, "DELETE callers");
  // 15+13+3+3 = 34 literal sites = craft 24 + wiring 10 routes.
  for (const frag of ["competitors", "observations", "claims", "submit",
    "approve", "reject", "kpi-templates", "kpi-templates/applied",
    "kpi-templates/apply", "reconciliation/run", "catch-up-plan",
    "economics", "dunning/plan", "dunning/run", "notifications/taxonomy",
    "notifications/taxonomy/decision", "revenue-truth", "/sync", "evaluate"])
    assert.ok(callers.includes(frag), frag);
});

test("panel: separate blocks, disabled-with-reason, honest wording", () => {
  for (const id of ["craft-records", "craft-competitors", "craft-claims",
    "craft-kpi", "wiring-money", "wiring-taxonomy", "wiring-revenue-truth"])
    assert.ok(panel.includes(`id="${id}"`), id);
  assert.ok(panel.includes("disabledReason"));
  assert.ok(panel.includes("Not sent — setup pending"));
  assert.ok(panel.includes("NOT_CONNECTED"));
  assert.ok(!/successLabel/.test(panel), "no optimistic success");
  assert.ok(src("app/operations/page.tsx").includes("CraftWiringPanel"));
  assert.ok(src("lib/api/client.ts").includes("export function apiDelete"));
});
