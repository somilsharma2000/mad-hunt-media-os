// R44 Team A: remaining grammar dents (R43-D/Devil list).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const fin = read("components/sections/FinanceSection.tsx");
const appr = read("components/sections/ApprovalsSection.tsx");
const tik = read("components/sections/TicketsSection.tsx");
const home = read("components/sections/HomeSection.tsx");
const rep = read("components/sections/ReportsSection.tsx");
const cli = read("components/sections/ClientsSection.tsx");
const intg = read("components/sections/IntegrationsSection.tsx");
const setg = read("components/sections/SettingsSection.tsx");

test("finance: search in register toolbar, disabled actions below register", () => {
  assert.ok(fin.indexOf('placeholder="Search invoices') < fin.indexOf("Issue invoice"));
  assert.ok(fin.indexOf("Invoice register pages") < fin.indexOf("Issue invoice"));
  assert.match(fin, /repeat\(3, minmax\(0, 1fr\)\) !important/); // no 2+1 KPI orphan
  assert.ok(!fin.includes("nth-child(3) { grid-column: 1 / -1"));
});

test("queues phone: chips wrap, status pill below full-width title", () => {
  for (const [src, p] of [[appr, "appr"], [tik, "tik"]]) {
    assert.match(src, new RegExp(`\\.${p}-chip-row \\{[^}]*flex-wrap: wrap !important`));
    assert.match(src, new RegExp(`\\.${p}-row-btn \\{ grid-template-columns: minmax\\(0, 1fr\\) 28px`));
    assert.match(src, new RegExp(`\\.${p}-pill \\{ grid-column: 1;`));
  }
});

test("home: no repeated owner eyebrow, rank reason inline in meta", () => {
  assert.ok(!home.includes("Owner: ${owner}"));
  assert.match(home, /Not assigned yet/);
  assert.match(home, /mh-rank-reason" style=\{\{ display: "inline"/);
});

test("reports list one voice; clients setup next-step is plain meta", () => {
  assert.ok(!rep.includes('fontFamily: fraunces, fontStyle: "italic", fontSize: 16'));
  assert.ok(!cli.includes("min-width: 216px"));
  assert.match(cli, /identical setup next-step on every row is/);
});

test("integrations attention is paper; settings hint/tick density", () => {
  assert.match(intg, /attentionCard: \{\s*backgroundColor: V\.paper/);
  assert.match(intg, /int-attention-row > button \{ width: 100%/);
  assert.match(setg, /@media \(min-width: 900px\) \{ \.stg-scroll-hint \{ display: none; \} \}/);
  assert.match(setg, /clip: "rect\(0 0 0 0\)"[^>]*>Yes</);
});
