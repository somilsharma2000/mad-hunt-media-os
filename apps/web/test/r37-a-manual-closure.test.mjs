// R37-A regressions: manual-revoke closure web caller (R36-B API).
// Parser honesty (providerRevoked/systemProviderRevoked literal
// false, exact status/kind, slot cross-check), exact deep link,
// literal caller, evidence-before-decision block, disabled-with-
// reason. Route-accounting entry removal is coordinator-owned
// (scripts/ outside this team's apps/web ownership).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  manualClosureDeepLink,
  parseConnectionManualClosure,
  parseManualRevokeClosure,
} from "../src/lib/api/connections-contracts.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");
const callers = src("lib/api/connections.ts");
const panel = src("components/sections/ConnectionsPanel.tsx");

const slot = {
  id: "conn1", tenantId: "t1", scope: "client", type: "META",
  status: "revoked", state: "REVOKED", label: null,
  externalAccountId: "act_1", scopes: [], credentialStored: false,
  providerVerified: false, connectedById: "m1", lastSyncAt: null,
  tokenExpiresAt: null, tokenExpiryNote: null, lastError: null,
  quotaUsedPct: null, version: 3,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
};
const closure = {
  closureKind: "manual_external_assertion",
  recordedById: "sa1", performedBy: "sa1",
  performedAt: "2026-12-09T01:00:00.000Z",
  recordedAt: "2026-12-09T02:00:00.000Z",
  evidenceNote: "Revoked token in provider console, checked list empty.",
  providerRevoked: false, systemProviderRevoked: false,
};
const body = {
  slot, replayed: false,
  manualActionDedupeKey: "connection-provider-revoke:conn1:v3",
  manualActionStatus: "CLOSED_BY_SA_ASSERTION",
  closure, providerRevoked: false,
  instruction: "Assertion only; providerRevoked remains false.",
};

test("closure parser: honest shape only, revoked flags literal false", () => {
  assert.equal(parseManualRevokeClosure(closure).performedBy, "sa1");
  assert.equal(parseManualRevokeClosure({ ...closure, providerRevoked: true }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, systemProviderRevoked: true }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, providerRevoked: undefined }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, closureKind: "provider_confirmed" }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, performedAt: "not-a-date" }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, recordedAt: "" }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, evidenceNote: "" }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, evidenceNote: "x".repeat(501) }), null);
  assert.equal(parseManualRevokeClosure({ ...closure, performedBy: "x".repeat(121) }), null);
});

test("response parser: cross-checked slot, exact status, poisons rejected", () => {
  const ok = parseConnectionManualClosure(body, "conn1");
  assert.equal(ok.manualActionStatus, "CLOSED_BY_SA_ASSERTION");
  assert.equal(ok.providerRevoked, false);
  // Another slot/client's closure never parses for this connection.
  assert.equal(parseConnectionManualClosure(body, "conn2"), null);
  assert.equal(parseConnectionManualClosure(
    { ...body, slot: { ...slot, id: "conn2", tenantId: "t2" } }, "conn1"), null);
  assert.equal(parseConnectionManualClosure({ ...body, providerRevoked: true }, "conn1"), null);
  assert.equal(parseConnectionManualClosure(
    { ...body, manualActionStatus: "DELIVERED" }, "conn1"), null);
  assert.equal(parseConnectionManualClosure({ ...body, replayed: "no" }, "conn1"), null);
  assert.equal(parseConnectionManualClosure({ ...body, instruction: "" }, "conn1"), null);
  assert.equal(parseConnectionManualClosure(
    { ...body, manualActionDedupeKey: "x".repeat(257) }, "conn1"), null);
  assert.equal(parseConnectionManualClosure(
    { ...body, manualActionDedupeKey: null }, "conn1").manualActionDedupeKey, null);
  assert.equal(parseConnectionManualClosure({ ...body, closure: undefined }, "conn1"), null);
});

test("deep link is exact and encoded", () => {
  assert.equal(manualClosureDeepLink("conn1"),
    "/?role=super_admin&section=integrations&manualClosureConnection=conn1#connection-manual-closure");
  assert.equal(manualClosureDeepLink("c 1/x"),
    "/?role=super_admin&section=integrations&manualClosureConnection=c+1%2Fx#connection-manual-closure");
});

test("route has a literal method caller with slot cross-check", () => {
  assert.ok(callers.includes(
    "apiPost(\n    `/api/admin/connections/${encodeURIComponent(id)}/revoke/manual-closure`"));
  assert.ok(callers.includes("parseConnectionManualClosure(body, id)"));
  assert.ok(callers.includes("export function recordManualRevokeClosure("));
});

test("panel: evidence-before-decision block, honest states", () => {
  assert.ok(panel.includes('id="connection-manual-closure"'));
  assert.ok(panel.includes("Evidence before decision"));
  assert.ok(panel.includes("Load closure evidence"));
  assert.ok(panel.includes("providerRevoked stays false"));
  assert.ok(panel.includes("manualClosureDeepLink(closureIdTrimmed)"));
  assert.ok(panel.includes('"manualClosureConnection"'));
  assert.ok(panel.includes("disabledReason={closureReason}"));
  assert.ok(panel.includes("disabledReason={closureEvidenceReason}"));
  // Decision cannot unlock on stale evidence for another connection.
  assert.ok(panel.includes("closureEvidence.id !== closureIdTrimmed"));
  assert.ok(panel.includes("data.id === closureIdTrimmed"));
  assert.ok(!/successLabel/.test(panel), "no optimistic success");
});
