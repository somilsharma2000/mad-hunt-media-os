// R28-A tests: client-approval eligibility (evidence-before-decision,
// maker != approver, named approver, unconfigured) and operations
// wire validators (money null never coerced, bad row poisons list).
// Pure-logic proof only — NOT rendered/axe proof (Playwright NOT-RUN).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalDecisionEligibility,
  notConnectedEvidence,
  ARTEFACT_PREVIEW_NOT_CONNECTED,
} from "../src/lib/approvalEvidence.ts";
import {
  parseClientMoney,
  parseHomeSummary,
  parseLead,
  parseReport,
} from "../src/lib/api/operations-contracts.ts";

const base = {
  apiConfigured: true,
  identityUserId: "approver-1",
  approval: {
    status: "PENDING", version: 3, makerId: "maker-1",
    assignedApproverId: "approver-1",
  },
  evidence: {
    kind: "image", previewUrl: "https://example.invalid/v3.png",
    version: "v3", previewVersion: "v3", makerName: "maker-1",
  },
};

test("eligible only with exact-version preview + named approver + not maker", () => {
  assert.equal(approvalDecisionEligibility(base).canDecide, true);
});

test("unconfigured API blocks with setup-pending reason", () => {
  const r = approvalDecisionEligibility({ ...base, apiConfigured: false });
  assert.equal(r.canDecide, false);
  assert.match(r.blockedReason, /setup pending/);
});

test("maker can never approve own work", () => {
  const r = approvalDecisionEligibility({
    ...base, identityUserId: "maker-1",
    approval: { ...base.approval, assignedApproverId: "maker-1" },
  });
  assert.equal(r.canDecide, false);
  assert.match(r.blockedReason, /maker can never approve/);
});

test("non-named approver and unknown identity block", () => {
  assert.equal(
    approvalDecisionEligibility({ ...base, identityUserId: "other" }).canDecide,
    false,
  );
  assert.equal(
    approvalDecisionEligibility({ ...base, identityUserId: null }).canDecide,
    false,
  );
});

test("NOT_CONNECTED preview evidence blocks decision (blind approval)", () => {
  const r = approvalDecisionEligibility({
    ...base, evidence: notConnectedEvidence(3),
  });
  assert.equal(r.canDecide, false);
  assert.match(r.blockedReason, /no preview of v3/);
  assert.match(ARTEFACT_PREVIEW_NOT_CONNECTED, /NOT_CONNECTED/);
  assert.equal(notConnectedEvidence(3).previewUrl, null);
});

test("already-decided approval cannot be decided again", () => {
  const r = approvalDecisionEligibility({
    ...base, approval: { ...base.approval, status: "APPROVED" },
  });
  assert.equal(r.canDecide, false);
  assert.match(r.blockedReason, /Already decided/);
});

test("money validators keep null, reject invented shapes", () => {
  assert.deepEqual(
    parseClientMoney({ clientId: "c1", retainerAmount: null, currency: "INR" }),
    { clientId: "c1", retainerAmount: null, currency: "INR" },
  );
  assert.equal(parseClientMoney({ clientId: "c1", currency: "INR" }), null);
  const summary = parseHomeSummary({
    rosterTotal: 9, setupPending: 9, onboarding: 0, active: 0, paused: 0,
    offboarding: 0, archived: 0, churned: 0, retainerTotal: null,
    currency: null, source: "DB_CANONICAL",
  });
  assert.equal(summary.retainerTotal, null);
});

test("lead/report validators reject malformed rows", () => {
  assert.equal(parseLead({ id: "l1", name: "A" }), null);
  assert.equal(parseLead({ id: "l1", name: "A", status: "NEW" }).estimatedValue, undefined);
  assert.equal(parseReport({
    id: "r1", clientId: "c1", title: "T", status: "DRAFT", makerId: "m1",
    sections: { summary: 42 }, version: 1, revision: 1,
  }), null);
});
