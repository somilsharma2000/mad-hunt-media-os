// R41 Finance placement/premium: search belongs to the invoice register
// toolbar, never above the money decision. Order locked:
// scope/month -> Money summary -> Needs chasing -> Invoice register
// (search + status filter) -> table -> pagination.
// Rendering proof is the screenshot/axe probe in run41-finance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(
  new URL("../src/components/sections/FinanceSection.tsx", import.meta.url),
  "utf8",
);
const at = (needle) => {
  const i = src.indexOf(needle);
  assert.notEqual(i, -1, `missing: ${needle}`);
  return i;
};

test("staff order: month, money decision, chase, register, search, filter, pagination", () => {
  const order = [
    'aria-label="Choose a month"',
    "Money — {searching",
    "Needs chasing",
    "Invoice register",
    "<SearchInput",
    'aria-label="Filter invoices by status"',
    "<Pagination",
  ].map(at);
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
});

test("search renders once, in the register toolbar, scoped to all months", () => {
  assert.equal(src.split("<SearchInput").length - 1, 1);
  assert.match(src, /placeholder="Search invoices — all months"/);
  // No-match search keeps the register (and its search field) mounted so
  // the query stays editable instead of vanishing with the results.
  assert.match(src, /effectiveInvoices\.length > 0 \|\| searching/);
});

test("money scope unchanged: scope first, search matches from scoped register", () => {
  assert.match(src, /filterByClientScope\(/);
  assert.match(src, /searchMatches = searching\s*\? scopedInvoices\.filter/);
  assert.match(src, /const effectiveInvoices = searchMatches \?\? monthInvoices/);
});

test("demo honesty and unavailable-action reasons stay visible", () => {
  assert.match(src, /Demo figures — not amounts owed\./);
  assert.match(src, /Setup pending — issuing, reminders, payment recording and downloads/);
  assert.match(src, /nothing will be sent or recorded here/);
});

test("client order: what you owe before your invoices, no client search", () => {
  assert.ok(at("What you owe") < at("Your invoices — {monthLabel}"));
  assert.match(src, /const searchQuery = isClient \? "" : query/);
});

test("44px targets and reduced-motion guard", () => {
  assert.match(src, /minHeight: 44/);
  assert.match(src, /prefers-reduced-motion: reduce/);
  assert.match(src, /\.mh-f-search \{ flex-basis: 100% !important/);
});
