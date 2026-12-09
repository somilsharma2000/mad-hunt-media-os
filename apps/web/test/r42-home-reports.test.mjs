// R42 dashboard grammar (team A): Answer -> Evidence -> footnote.
// Home: pulse is one short line, Team headings distinct per purpose.
// Reports: no meta-copy before the verdict, chooser is one scrollable
// row, demo stated once (list StatusLine / detail cover chip).
// Clients: retrieval task, so search stays first in its toolbar and
// the Showing X of Y count footnote is always verifiable.
// Rendering proof is a separate screenshot probe; this locks order/copy.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name) =>
  readFileSync(
    new URL(`../src/components/sections/${name}`, import.meta.url),
    "utf8",
  );
const home = read("HomeSection.tsx");
const reports = read("ReportsSection.tsx");
const clients = read("ClientsSection.tsx");
const at = (src, needle) => {
  const i = src.indexOf(needle);
  assert.notEqual(i, -1, `missing: ${needle}`);
  return i;
};

test("home order: greeting, pulse, demo line, needs, money", () => {
  // Slice from the render header: block consts are defined earlier.
  const render = home.slice(at(home, "<header"));
  const order = [
    'className="hs-greeting"',
    'className="hs-pulse"',
    "Assumed figures — not measured or owed.",
    "needsSection}",
    "{moneyCard}",
  ].map((n) => at(render, n));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("home pulse: one line on phone, trailing explainers removed", () => {
  assert.match(
    home,
    /@media \(max-width: 640px\) \{ \.hs-pulse \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \} \}/,
  );
  for (const gone of [
    "top 3 shown below, ranked",
    "Ranked below, most urgent first",
    "Start with the first one below",
    "everything else is with us",
    "New assignments will appear here",
  ]) {
    assert.ok(!home.includes(gone), `pulse explainer still present: ${gone}`);
  }
  // Demo honesty retained once in header, money chip retained on figures.
  assert.match(home, /<StatusLine demo>/);
  assert.match(home, /\{moneyDemo \? <DemoDataChip \/> : null\}/);
});

test("home team headings: summary and per-member blocks read distinctly", () => {
  assert.match(home, />Team &amp; work<\/h2>/);
  assert.match(home, />Workload by member<\/h2>/);
  assert.match(home, /aria-label="Workload by member"/);
  assert.ok(!home.includes(">Team workload</h2>"));
});

test("reports: verdict not preceded by meta-copy, demo once per view", () => {
  assert.ok(!reports.includes("Verdict first. Every number names its source"));
  // List view: one StatusLine labels the rows (rows carry no chip).
  assert.match(reports, /not shared with clients/); assert.match(reports, /Assumed, not measured results\./);
  assert.equal(reports.split("<StatusLine demo>").length - 1, 1);
  // Detail view: cover chip is the label, verdict is article section 1
  // before the KPI evidence.
  assert.ok(at(reports, "{isDemoReport(report) ? <DemoDataChip /> : null}") <
    at(reports, '"1. Verdict"'));
  assert.ok(at(reports, '"1. Verdict"') < at(reports, '"2. KPI scorecard"'));
});

test("reports chooser: one scrollable row, 44px targets kept", () => {
  assert.match(reports, /className="rep-noprint rep-chooser"/);
  assert.match(reports, /flexWrap: "nowrap", overflowX: "auto"/);
  assert.match(reports, /\.rep-chooser > button \{ flex: 0 0 auto; white-space: nowrap; \}/);
  const chooser = reports.slice(at(reports, 'aria-label="Choose a report"'));
  assert.match(chooser.slice(0, 2000), /minHeight: 44/);
  assert.match(chooser.slice(0, 2000), /aria-pressed=\{current\}/);
});

test("clients: summary line, then search first in toolbar, count footnote", () => {
  const order = [
    "<StatusLine demo={hasDemo}>{statusText}.</StatusLine>",
    'aria-label="Search clients by name or niche"',
    'aria-label="Filter clients by status"',
    "Showing {filtered.length} of {visibleClients.length} clients",
  ].map((n) => at(clients, n));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  // Count always rendered when clients exist, announced on change.
  assert.match(clients, /\{visibleClients\.length > 0 \? \(\s*<p style=\{S\.countLine\} aria-live="polite">/);
  assert.ok(!clients.includes("filtered.length !== visibleClients.length"));
  // Search + chips keep 44px targets; disabled Add keeps its reason.
  assert.match(clients, /height: 44/);
  assert.match(clients, /Client onboarding isn't available yet\./);
});
