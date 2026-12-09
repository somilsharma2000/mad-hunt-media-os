// Web unit tests (Run25-E; audit E-5: web had ZERO automated tests).
// Runner: node:test with Node's built-in TypeScript type-stripping —
// no new dependency, runs offline. Scope is deliberately honest: pure
// logic in src/lib only. Component/DOM tests still need vitest +
// Testing Library (documented in docs/R25E-PRIMITIVES.md), and these
// tests prove nothing about API/DB/auth behaviour.
import { test } from "node:test";
import assert from "node:assert/strict";
import { paginate, clampPage, pageSummary } from "../src/lib/pagination.ts";
import { bannerCopy, isStale, STALE_AFTER_MS } from "../src/lib/connectivity.ts";
import { decisionGate, confirmSentence } from "../src/lib/approvalEvidence.ts";
import { rankReason } from "../src/lib/rankReason.ts";

const rows = Array.from({ length: 137 }, (_, i) => i + 1);

test("paginate: middle page slice + summary", () => {
  const s = paginate(rows, 2, 25);
  assert.equal(s.from, 26);
  assert.equal(s.to, 50);
  assert.equal(s.totalPages, 6);
  assert.equal(pageSummary(s), "Showing 26–50 of 137");
  assert.equal(s.hasPrev, true);
  assert.equal(s.hasNext, true);
});

test("paginate: stale deep link clamps to last page, never empty", () => {
  const s = paginate(rows, 99, 25);
  assert.equal(s.page, 6);
  assert.equal(s.to, 137);
  assert.equal(s.hasNext, false);
});

test("paginate: empty list is explicit, page 1 of 1", () => {
  const s = paginate([], 3, 25);
  assert.equal(s.page, 1);
  assert.equal(s.from, 0);
  assert.equal(pageSummary(s), "No results");
});

test("clampPage: garbage input falls back to page 1", () => {
  assert.equal(clampPage(Number.NaN, 100, 25), 1);
  assert.equal(clampPage(0, 100, 25), 1);
  assert.equal(clampPage(-4, 100, 25), 1);
});

test("banner: offline names the data-as-of time", () => {
  const t = new Date("2026-12-09T11:02:00").getTime();
  const copy = bannerCopy("offline", { offlineSince: t, now: t + 1000 });
  assert.equal(copy.show, true);
  assert.match(copy.text, /Offline — showing data as of 11:02/);
});

test("banner: reconnected never claims data is updated", () => {
  const copy = bannerCopy("reconnected", { now: Date.now() });
  assert.equal(copy.show, true);
  assert.match(copy.text, /has not been updated/);
});

test("banner: online + fresh data shows nothing; stale data warns", () => {
  const now = Date.now();
  assert.equal(bannerCopy("online", { dataAsOf: now, now }).show, false);
  const stale = bannerCopy("online", {
    dataAsOf: now - STALE_AFTER_MS - 1,
    now,
  });
  assert.equal(stale.show, true);
  assert.match(stale.text, /may have changed/);
  assert.equal(isStale(null, now), false);
});

test("decisionGate: no preview blocks decision (blind approval)", () => {
  const gate = decisionGate({ kind: "none", version: "v3" });
  assert.equal(gate.canDecide, false);
  assert.match(gate.blockedReason, /no preview of v3/);
});

test("decisionGate: unidentified version blocks decision", () => {
  const gate = decisionGate({ kind: "image", previewUrl: "https://x/y.png" });
  assert.equal(gate.canDecide, false);
  assert.match(gate.blockedReason, /not identified/);
});

test("decisionGate: preview/version mismatch blocks decision", () => {
  const gate = decisionGate({
    kind: "image",
    previewUrl: "https://x/y.png",
    version: "v3",
    previewVersion: "v2",
  });
  assert.equal(gate.canDecide, false);
  assert.match(gate.blockedReason, /preview shows v2/);
});

test("decisionGate: matching preview + version allows decision", () => {
  const gate = decisionGate({
    kind: "image",
    previewUrl: "https://x/y.png",
    version: "v3",
    previewVersion: "v3",
  });
  assert.equal(gate.canDecide, true);
  assert.equal(gate.blockedReason, null);
});

test("confirmSentence names exact version and maker", () => {
  const text = confirmSentence("approve", { kind: "image", version: "v3", makerName: "Asha" });
  assert.match(text, /Approve v3 by Asha/);
});

test("rankReason: explains from existing fields, invents no score", () => {
  assert.equal(rankReason({ kind: "invoice", statusWord: "Overdue", context: "Due 2026-12-01 — unpaid" }), "Why here: overdue money");
  assert.equal(rankReason({ kind: "ticket", context: "SLA breached — due x" }), "Why here: SLA breached");
  assert.equal(rankReason({ kind: "approval", context: "Waiting 49h — f v2" }), "Why here: waiting 49h, longest first");
  assert.equal(rankReason({ kind: "setup" }), "Why here: setup blocks other work");
});
