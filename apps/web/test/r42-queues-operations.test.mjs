// R42 queues + Operations placement (Run41 laws 2/6 + Operations):
// Approvals/Tickets search+chips sit in a StickyToolbar directly above
// the queue they filter, status/evidence line first and outside the
// sticky bar; Operations gets a sticky jump bar and Import moves last.
// Source-order proof only — rendered sticky behaviour needs screenshots.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const appr = read("../src/components/sections/ApprovalsSection.tsx");
const tik = read("../src/components/sections/TicketsSection.tsx");
const ops = read("../src/app/operations/page.tsx");

const at = (src, needle, from = 0) => {
  const i = src.indexOf(needle, from);
  assert.notEqual(i, -1, `missing: ${needle}`);
  return i;
};
const ordered = (src, needles) => {
  const idx = needles.map((n) => at(src, n));
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b), needles.join(" -> "));
};

for (const [name, src, label, searchId] of [
  ["Approvals", appr, "Filter approvals", "appr-search"],
  ["Tickets", tik, "Filter tickets", "tik-search"],
]) {
  test(`${name}: status line first, sticky search+chips directly above queue`, () => {
    assert.match(src, /import \{ StickyToolbar \} from "@\/components\/ui\/ListPrimitives";/);
    assert.equal(src.split("<StickyToolbar").length - 1, 1);
    ordered(src, ["<StatusLine", `<StickyToolbar label="${label}">`, `id="${searchId}"`, 'role="group"']);
    // Queue/empty states render after the toolbar closes.
    assert.ok(at(src, "</StickyToolbar>") < at(src, "{noticeBlock}", at(src, "</StickyToolbar>")));
  });

  test(`${name}: sticky offset pinned under 56px topbar, compact phone bar`, () => {
    // --mh-topbar-height is never set globally; unscoped, the toolbar
    // would slide under the sticky topbar and disappear.
    assert.match(src, /--mh-topbar-height: 56px;/);
    assert.match(src, /chip-row \{[^}]*flex-wrap: wrap !important; overflow-x: visible;/); // R44: chips wrap, never cut off
    assert.match(src, /search-wrap \{ flex-basis: 100% !important;/);
    assert.match(src, /minHeight: 44/);
  });
}

test("Tickets: Raise inside sticky bar, disabled reason visible below it", () => {
  const bar = at(tik, "<StickyToolbar");
  const barEnd = at(tik, "</StickyToolbar>");
  const raise = at(tik, "tik-secondary tik-raise-btn");
  assert.ok(bar < raise && raise < barEnd);
  assert.match(tik, /aria-describedby=\{!canRaise \? "tik-raise-reason" : undefined\}/);
  const reason = at(tik, 'id="tik-raise-reason"');
  assert.ok(reason > barEnd, "reason must not inflate sticky height");
  assert.match(tik, /No clients assigned yet — a ticket can be raised here once assignment setup is complete\./);
  // Honesty preserved: local raise never claims saved/sent.
  assert.match(tik, /setup pending, not saved or sent yet/);
});

test("Approvals: honesty preserved, no fake publish/success", () => {
  assert.match(appr, /Publish approved version — setup pending/);
  assert.match(appr, /not saved yet/);
});

test("Operations: sticky jump bar first, panels in order, Import last", () => {
  ordered(ops, [
    'aria-label="Operations sections"',
    "<OperationsPanel />",
    "<AdminWorkflowPanel />",
    "<CraftWiringPanel />",
    "<ImportPanel />",
  ]);
  for (const id of ["operations-overview", "operations-admin", "operations-craft", "operations-import"]) {
    assert.match(ops, new RegExp(`href: "#${id}"`));
    assert.match(ops, new RegExp(`id="${id}"`));
  }
  for (const label of ["Overview", "Admin & money", "Craft & wiring", "Import"]) {
    assert.ok(ops.includes(`label: "${label}"`), label);
  }
  // Jump bar pinned under topbar; targets clear both sticky bars; 44px links.
  assert.match(ops, /className="mh-sticky-toolbar"/);
  assert.match(ops, /top: 56,/);
  assert.match(ops, /scrollMarginTop: 133/);
  assert.match(ops, /minHeight: 44/);
  assert.match(ops, /flexWrap: "nowrap"/);
});
