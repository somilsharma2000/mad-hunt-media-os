// R29-G web evidence gate: local preview evidence only unblocks a
// decision when server PREVIEW_READY + exact version + exact sha256 +
// fetched object URL all line up. Every mismatch stays blind-blocked.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalDecisionEligibility,
  decisionGate,
  evidenceFromServerPreview,
} from "../src/lib/approvalEvidence.ts";

const SHA = "a".repeat(64);
const readyServer = {
  state: "PREVIEW_READY",
  canDecide: true,
  blockedReason: null,
  evidence: {
    kind: "image",
    previewUrl: "/api/artefacts/previews/id-1/content",
    version: "v3",
    previewVersion: "v3",
    sha256: SHA,
    previewSha256: SHA,
    storageLabel: "EPHEMERAL_LOCAL",
  },
};
const input = { version: 3, sha256: SHA, previewObjectUrl: "blob:preview-1" };

test("READY exact version+sha evidence unblocks eligibility, labelled local", () => {
  const evidence = evidenceFromServerPreview(readyServer, input);
  assert.equal(evidence.kind, "image");
  assert.equal(evidence.previewUrl, "blob:preview-1");
  assert.equal(evidence.storageLabel, "EPHEMERAL_LOCAL");
  const eligibility = approvalDecisionEligibility({
    apiConfigured: true,
    identityUserId: "approver-1",
    approval: {
      status: "PENDING", version: 3, makerId: "maker-1",
      assignedApproverId: "approver-1",
    },
    evidence,
  });
  assert.equal(eligibility.canDecide, true);
});

test("non-READY / null server evidence stays blocked with no preview", () => {
  for (const server of [
    null,
    { ...readyServer, state: "NOT_CONNECTED", canDecide: false },
    { ...readyServer, state: "NOT_FOUND", canDecide: false },
    { ...readyServer, state: "INTEGRITY_FAILED", canDecide: false },
    { ...readyServer, canDecide: false },
  ]) {
    const evidence = evidenceFromServerPreview(server, input);
    assert.equal(evidence.kind, "none");
    assert.equal(evidence.previewUrl, null);
    assert.equal(decisionGate(evidence).canDecide, false);
  }
});

test("version/sha/object-url mismatches stay blocked even if server says READY", () => {
  const cases = [
    evidenceFromServerPreview(readyServer, { ...input, version: 4 }),
    evidenceFromServerPreview(readyServer, { ...input, sha256: "b".repeat(64) }),
    evidenceFromServerPreview(readyServer, { ...input, sha256: null }),
    evidenceFromServerPreview(readyServer, { ...input, previewObjectUrl: null }),
    evidenceFromServerPreview(
      { ...readyServer, evidence: { ...readyServer.evidence, previewVersion: "v2" } },
      input,
    ),
    evidenceFromServerPreview(
      { ...readyServer, evidence: { ...readyServer.evidence, previewSha256: "c".repeat(64) } },
      input,
    ),
  ];
  for (const evidence of cases) {
    assert.equal(evidence.previewUrl, null);
    assert.equal(decisionGate(evidence).canDecide, false);
  }
});

test("decisionGate sha binding: known-but-mismatched hash blocks, matching passes", () => {
  const base = {
    kind: "image", previewUrl: "blob:x", version: "v3", previewVersion: "v3",
  };
  assert.equal(decisionGate({ ...base, sha256: SHA, previewSha256: SHA }).canDecide, true);
  assert.equal(
    decisionGate({ ...base, sha256: SHA, previewSha256: "d".repeat(64) }).canDecide,
    false,
  );
  assert.equal(decisionGate({ ...base, sha256: SHA }).canDecide, false);
  assert.equal(decisionGate({ ...base, previewSha256: SHA }).canDecide, false);
});
