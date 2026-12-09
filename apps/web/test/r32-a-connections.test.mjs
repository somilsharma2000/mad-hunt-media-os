// R32-A regressions: Super Admin connections web UI caller for the
// 7 R31-A routes. Parser honesty (no fake connected, tenant pinning,
// secret fields dropped) + source checks (literal caller paths,
// SA-only panel, disabled-with-reason, write-only credential).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  connectionPinLabel,
  connectionStatusLabel,
  parseConnectionMutation,
  parseConnectionSlot,
  parseConnectionTest,
  parseConnectionsList,
} from "../src/lib/api/connections-contracts.ts";

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8");

const slot = (over = {}) => ({
  id: "c1",
  tenantId: "tenant-a",
  scope: "client",
  type: "META",
  status: "setup_pending",
  state: "PENDING_APPROVAL",
  label: null,
  externalAccountId: "act_1",
  scopes: [],
  credentialStored: true,
  providerVerified: false,
  connectedById: "sa1",
  lastSyncAt: null,
  tokenExpiresAt: null,
  tokenExpiryNote: null,
  lastError: null,
  quotaUsedPct: null,
  version: 2,
  createdAt: "2026-12-09T00:00:00Z",
  updatedAt: "2026-12-09T00:00:00Z",
  ...over,
});

test("PENDING_APPROVAL parses and never labels connected", () => {
  const s = parseConnectionSlot(slot());
  assert.ok(s);
  assert.equal(connectionStatusLabel(s), "Pending approval — not connected");
  assert.equal(connectionPinLabel(s), "Pinned to client tenant tenant-a");
});

test("fake connected is rejected by parser", () => {
  assert.equal(
    parseConnectionSlot(slot({ status: "connected", state: "CONNECTED" })),
    null,
    "connected without providerVerified",
  );
  assert.equal(
    parseConnectionSlot(
      slot({ status: "connected", providerVerified: true, credentialStored: false }),
    ),
    null,
    "verified without credential",
  );
  const real = parseConnectionSlot(
    slot({ status: "connected", state: "CONNECTED", providerVerified: true }),
  );
  assert.equal(connectionStatusLabel(real), "Connected (provider-verified)");
});

test("tenant pinning inconsistency rejected; agency pin labelled", () => {
  assert.equal(parseConnectionSlot(slot({ scope: "agency" })), null);
  assert.equal(parseConnectionSlot(slot({ tenantId: null })), null);
  const agency = parseConnectionSlot(
    slot({ tenantId: null, scope: "agency", state: "NOT_CONNECTED", credentialStored: false }),
  );
  assert.equal(connectionPinLabel(agency), "Agency-level slot — pinned to no client");
  assert.equal(connectionStatusLabel(agency), "Not connected");
});

test("secret-shaped fields are dropped, never carried", () => {
  const s = parseConnectionSlot(
    slot({ credential: "supersecret", ciphertext: "x", token: "y" }),
  );
  assert.ok(s);
  assert.equal("credential" in s, false);
  assert.equal(JSON.stringify(s).includes("supersecret"), false);
});

test("list parser: counts must add up, encryption gate typed", () => {
  const ok = parseConnectionsList({
    encryption: { state: "NOT_CONFIGURED", reason: "vault key absent" },
    types: ["META"],
    slots: [slot()],
    counts: { total: 1, setup_pending: 1, connected: 0, revoked: 0, error: 0 },
  });
  assert.ok(ok);
  assert.equal(
    parseConnectionsList({
      encryption: { state: "NOT_CONFIGURED", reason: "x" },
      types: ["META"],
      slots: [slot()],
      counts: { total: 1, setup_pending: 0, connected: 1, revoked: 0, error: 0 },
    }),
    null,
    "connected count without matching slot status sum still sums — shape ok but slot mismatch",
  );
});

test("mutation + test parsers keep honest vocabulary", () => {
  assert.ok(parseConnectionMutation({ slot: slot(), replayed: false }));
  const t = parseConnectionTest({
    slot: slot(),
    result: "NOT_CONNECTED",
    reason: "no adapter",
    checkedAt: "2026-12-09T00:00:00Z",
  });
  assert.equal(t.result, "NOT_CONNECTED");
  assert.equal(
    parseConnectionTest({
      slot: slot(),
      result: "CONNECTED",
      reason: "x",
      checkedAt: "2026-12-09T00:00:00Z",
    }),
    null,
  );
});

test("caller: all 7 routes literal with right helper", () => {
  const api = src("lib/api/connections.ts");
  assert.match(api, /apiGet\("\/api\/admin\/connections"/);
  assert.match(api, /apiGet\(\s*`\/api\/admin\/connections\/\$\{encodeURIComponent\(id\)\}`/);
  assert.match(api, /apiPost\("\/api\/admin\/connections"/);
  assert.match(api, /apiPatch\(\s*`\/api\/admin\/connections\/\$\{encodeURIComponent\(id\)\}`/);
  assert.match(api, /apiPost\(\s*`\/api\/admin\/connections\/\$\{encodeURIComponent\(id\)\}\/credential`/);
  assert.match(api, /apiPost\(\s*`\/api\/admin\/connections\/\$\{encodeURIComponent\(id\)\}\/revoke`/);
  assert.match(api, /apiPost\(\s*`\/api\/admin\/connections\/\$\{encodeURIComponent\(id\)\}\/test`/);
  assert.match(src("lib/api/client.ts"), /export function apiPatch/);
});

test("panel: SA-only, disabled-with-reason, write-only credential", () => {
  const panel = src("components/sections/ConnectionsPanel.tsx");
  assert.match(panel, /role !== "super_admin"/);
  assert.match(panel, /isApiConfigured\(\)/);
  assert.match(panel, /disabledReason=\{setupReason\}/);
  assert.match(panel, /type="password"/);
  assert.match(panel, /autoComplete="off"/);
  assert.match(panel, /pending approval, not connected/);
  assert.match(panel, /connectionPinLabel\(slot\)/);
  assert.doesNotMatch(panel, /localStorage|sessionStorage/);
  const section = src("components/sections/IntegrationsSection.tsx");
  assert.match(section, /<ConnectionsPanel role=\{role\} \/>/);
});
