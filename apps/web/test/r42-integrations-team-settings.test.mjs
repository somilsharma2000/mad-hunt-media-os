// R42 dashboard grammar (Run41 report): Answer -> Evidence -> footnote.
// Integrations: deadline/status/attention before the search toolbar;
// search stays in the grouped-rows block it filters; disabled Connect
// demoted below rows; ConnectionsPanel collapsed below rows with
// deep-link auto-open so SA access is never buried.
// Team: status line scope+demo only; fixture note is table footer.
// Settings: SA leads connections health/profile, matrix second,
// preferences last. Rendering proof is separate screenshot/axe work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name) =>
  readFileSync(new URL(`../src/components/sections/${name}`, import.meta.url), "utf8");
const integrations = read("IntegrationsSection.tsx");
const team = read("TeamSection.tsx");
const settings = read("SettingsSection.tsx");
const at = (src, needle) => {
  const i = src.indexOf(needle);
  assert.notEqual(i, -1, `missing: ${needle}`);
  return i;
};
const ordered = (src, needles) => {
  const idx = needles.map((n) => at(src, n));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b), needles.join(" -> "));
};

test("integrations order: deadline, status, needs-you, toolbar/search, rows, connect footnote, setup disclosure", () => {
  ordered(integrations, [
    "WhatsApp billing deadline",
    "connection rows ·",
    "Needs you now — {attention.length}",
    "<StickyToolbar",
    "<SearchInput",
    'aria-label="Filter connections by status"',
    "Connect a platform</button>",
    "Super Admin connections setup",
    "<ConnectionsPanel role={role} />",
  ]);
});

test("integrations: search once in its block; no disabled Connect in sticky toolbar", () => {
  assert.equal(integrations.split("<SearchInput").length - 1, 1);
  const toolbar = integrations.slice(
    at(integrations, "<StickyToolbar"),
    at(integrations, "</StickyToolbar>"),
  );
  assert.ok(!toolbar.includes("Connect a platform"));
  assert.match(integrations, /placeholder="Search platform, client or type"/);
});

test("integrations: setup disclosure collapsed by default, deep link auto-opens, 44px summary", () => {
  assert.match(integrations, /<details\s+open=\{connectionsOpen\}/);
  assert.match(integrations, /has\("manualClosureConnection"\)/);
  assert.match(integrations, /window\.location\.hash === "#connection-manual-closure"/);
  assert.match(integrations, /<summary style=\{\{ minHeight: 44,/);
  // SA-only refusal untouched; panel still rendered exactly once.
  assert.match(integrations, /role !== "super_admin"/);
  assert.equal(integrations.split("<ConnectionsPanel role={role} />").length - 1, 1);
});

test("integrations honesty: demo chip, deadline, disabled reason stay visible", () => {
  assert.match(integrations, /<DemoDataChip \/>/);
  assert.match(integrations, /Connecting a platform isn&apos;t available yet\./);
  assert.match(integrations, /disabled aria-disabled="true"[^>]*>Connect a platform/);
});

test("team: status line scope+demo only; fixture note is table footer", () => {
  const status = team.slice(at(team, "<StatusLine"), at(team, "</StatusLine>"));
  assert.ok(!status.includes("demo fixture"), "fixture note must leave status line");
  assert.match(status, /Workload by member\./);
  assert.match(status, /active ·/); assert.ok(!status.includes("are demo data"), "R43: demo stated once by chip, not repeated in sentence");
  ordered(team, [
    "<StatusLine",
    'aria-label="Scrollable team table"',
    "</table>",
    "Support here is a demo fixture only",
  ]);
  assert.equal(team.split("Support here is a demo fixture only").length - 1, 1);
  assert.match(team, /billing stays with the Super Admin\./);
});

test("settings SA order: connections health/profile, access matrix, security, audit, preferences last", () => {
  ordered(settings, [
    "Connections health &amp; agency profile",
    "Access &amp; roles",
    "Break-glass &amp; security",
    "Audit — preview activity (not connected)",
    ">Preferences</h2>",
  ]);
  // Non-SA still gets Your access (after SA-only block), before security.
  ordered(settings, [
    "Connections health &amp; agency profile",
    ">Your access</h2>",
    "Break-glass &amp; security",
  ]);
  assert.match(settings, /role === "team" \|\| role === "client"/);
});

test("44px targets present in all three sections", () => {
  for (const src of [integrations, team, settings]) assert.match(src, /minHeight: 44/);
});
