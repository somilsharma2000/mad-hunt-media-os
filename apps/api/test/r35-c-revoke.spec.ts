// R35-C provider revoke slots: per-provider endpoint contracts,
// fail-closed, providerRevoked:false until live proof, audit+outbox
// in the revoke tx, local token deletion, no fake revoke success.
// Fakes only, no DB, no provider calls.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTION_TYPES } from "@agency-os/shared";
import { ConnectionsService } from "../src/connections/connections.service";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "../src/connections/connections-repository";
import {
  PROVIDER_REVOKE_CONTRACTS, PROVIDER_REVOKE_OUTBOX_EVENT,
  buildProviderRevokeOutboxEvent, planProviderRevocation,
  providerRevokeContract, resolveProviderRevokeEndpoint,
  validateProviderRevocationProof, type ProviderRevokeOutboxEvent,
} from "../src/connections/provider-revoke";
import { PROVIDERS } from "../src/connections/oauth/provider-registry";

const SA = {
  id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"],
  authTimeSec: Math.floor(Date.now() / 1000),
};
const row = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: "conn-1", tenantId: "tenant-1", type: "META",
  externalAccountId: "act_secret_roster", state: "PENDING_APPROVAL",
  label: "Client Meta", scopes: ["ads_read"], connectedById: null,
  lastSyncAt: null, tokenExpiresAt: null, tokenExpiryNote: null,
  lastError: null, quotaUsedPct: null, version: 3,
  createdAt: new Date(), updatedAt: new Date(), hasCredential: true, ...over,
});

interface Harness {
  repo: ConnectionsRepository;
  audits: { action: string; eventId?: string; targetId?: string; detail?: unknown }[];
  outbox: ProviderRevokeOutboxEvent[];
  deleted: { id: string; tenantId: string | null }[];
}
function harness(rows: ConnectionRow[], opts: {
  deleteCount?: number; failOutbox?: boolean;
} = {}): Harness {
  const audits: Harness["audits"] = [];
  const outbox: ProviderRevokeOutboxEvent[] = [];
  const deleted: Harness["deleted"] = [];
  const tx: ConnectionsTx = {
    lock: async () => undefined,
    findTenant: async () => ({ id: "tenant-1", status: "ACTIVE" }),
    list: async () => rows,
    findById: async (id) => rows.find((r) => r.id === id) ?? null,
    findSlot: async () => null,
    createSlot: async () => { throw new Error("unused"); },
    updateSlot: async (id, tenantId, data) => {
      const r = rows.find((x) => x.id === id && x.tenantId === tenantId);
      if (!r) return null;
      Object.assign(r, data, { version: r.version + 1 });
      return r;
    },
    upsertToken: async () => undefined,
    deleteToken: async (id, tenantId) => {
      deleted.push({ id, tenantId });
      const n = opts.deleteCount ?? 1;
      if (n === 1) {
        const r = rows.find((x) => x.id === id);
        if (r) r.hasCredential = false;
      }
      return n;
    },
    enqueueProviderRevokeOutbox: async (event) => {
      if (opts.failOutbox) throw new Error("outbox insert failed");
      if (outbox.some((e) => e.dedupeKey === event.dedupeKey))
        return { duplicate: true };
      outbox.push(event);
      return { duplicate: false };
    },
    findAudit: async (eventId) => {
      const a = audits.find((x) => x.eventId === eventId);
      return a ? { eventId, targetId: a.targetId ?? null, detail: a.detail } : null;
    },
    appendAudit: async (action, o) => {
      audits.push({ action, eventId: o.eventId, targetId: o.targetId, detail: o.detail });
    },
  };
  return { repo: { run: (fn) => fn(tx) }, audits, outbox, deleted };
}

describe("R35-C revoke contracts", () => {
  it("one contract per connection type, all implemented:false", () => {
    expect(PROVIDER_REVOKE_CONTRACTS.map((c) => c.connectionType).sort())
      .toEqual([...CONNECTION_TYPES].sort());
    for (const c of PROVIDER_REVOKE_CONTRACTS) {
      expect(c.implemented).toBe(false);
      expect(c.note).toMatch(/local revoke|Local revoke/);
      expect(c.successProof.length).toBeGreaterThan(20);
    }
    // Unknown type fails closed to no-slot, no invented endpoint.
    const unknown = providerRevokeContract("NOPE");
    expect(unknown.mode).toBe("no_adapter_slot");
    expect(unknown.defaultEndpoint).toBeUndefined();
    expect(unknown.endpointEnv).toBeUndefined();
  });

  it("Google contract verified-official default; Meta/WhatsApp env-pinned only; Razorpay manual", () => {
    for (const t of ["GOOGLE_ADS", "GA4", "DRIVE", "CALENDAR"]) {
      const c = providerRevokeContract(t);
      expect(c.docsStatus).toBe("verified_official");
      expect(c.defaultEndpoint).toBe("https://oauth2.googleapis.com/revoke");
      expect(c.method).toBe("POST");
    }
    for (const t of ["META", "WHATSAPP", "INSTAGRAM"]) {
      const c = providerRevokeContract(t);
      expect(c.defaultEndpoint).toBeUndefined();
      expect(c.endpointEnv).toMatch(/_OAUTH_REVOKE_ENDPOINT$/);
      expect(resolveProviderRevokeEndpoint(c, {}).configured).toBe(false);
    }
    expect(providerRevokeContract("RAZORPAY").mode).toBe("manual_console_only");
    // Registry slots derive from the same contracts (no drift).
    for (const d of PROVIDERS) {
      expect(d.providerRevoke.contract).toBe(providerRevokeContract(d.connectionType));
      expect(d.providerRevoke.implemented).toBe(false);
    }
  });

  it("endpoint resolution fail-closed: http/creds/query/fragment/invalid rejected, value withheld", () => {
    const meta = providerRevokeContract("META");
    for (const bad of [
      "http://graph.example/revoke", "https://user:pass@graph.example/revoke",
      "https://graph.example/revoke?token=x", "https://graph.example/revoke#frag",
      "not a url",
    ]) {
      const r = resolveProviderRevokeEndpoint(meta, { META_OAUTH_REVOKE_ENDPOINT: bad });
      expect(r.configured).toBe(false);
      expect(r.endpoint).toBeNull();
      expect(r.reason).not.toContain(bad);
    }
    const ok = resolveProviderRevokeEndpoint(meta,
      { META_OAUTH_REVOKE_ENDPOINT: "https://graph.example/revoke" });
    expect(ok.configured).toBe(true);
    // Configured endpoint still does NOT implement revocation.
    const plan = planProviderRevocation({
      type: "META", hadCredential: true, wasProviderVerified: true,
      env: { META_OAUTH_REVOKE_ENDPOINT: "https://graph.example/revoke" },
    });
    expect(plan.endpointConfigured).toBe(true);
    expect(plan.providerRevoked).toBe(false);
    expect(plan.providerAction).toBe("MANUAL_PROVIDER_CONSOLE");
  });

  it("adapter success-shaped proof is rejected while implemented:false", () => {
    for (const c of PROVIDER_REVOKE_CONTRACTS) {
      const v = validateProviderRevocationProof(c,
        { providerConfirmed: true, method: "provider_endpoint", httpStatus: 200 });
      expect(v.providerRevoked).toBe(false);
    }
  });
});

describe("R35-C revoke path: local deletion + audit + outbox", () => {
  it("deletes local token, enqueues secret-free manual-action outbox, audits providerRevoked:false", async () => {
    const h = harness([row({
      providerVerifiedAt: new Date(), verifiedExternalAccountId: "act_secret_roster",
    })]);
    const svc = new ConnectionsService(h.repo, {});
    const out = await svc.revoke(SA, "conn-1", { idempotencyKey: "revoke-key-0001" });
    expect(out.replayed).toBe(false);
    expect(out.slot.status).toBe("revoked");
    expect(out.slot.credentialStored).toBe(false);
    expect(out.providerRevocationPlan.providerRevoked).toBe(false);
    expect(out.providerRevocationPlan.localCredentialDeleted).toBe(true);
    expect(out.providerRevocationPlan.wasProviderVerified).toBe(true);
    expect(h.deleted).toEqual([{ id: "conn-1", tenantId: "tenant-1" }]);
    expect(h.outbox).toHaveLength(1);
    expect(h.outbox[0].eventType).toBe(PROVIDER_REVOKE_OUTBOX_EVENT);
    expect(h.outbox[0].dedupeKey).toBe("connection-provider-revoke:conn-1:v3");
    expect(h.outbox[0].payload).toMatchObject({
      providerRevoked: false, manualActionRequired: true,
      providerAction: "MANUAL_PROVIDER_CONSOLE",
    });
    const blob = JSON.stringify({ audits: h.audits, outbox: h.outbox });
    expect(blob).not.toContain("act_secret_roster");
    expect(blob).not.toContain("Client Meta");
    expect(blob).toContain('"providerRevoked":false');
    expect(blob).not.toContain('"providerRevoked":true');
  });

  it("no credential: no outbox, audit credentialDeleted:false (not fake deletion)", async () => {
    const h = harness([row({ state: "NOT_CONNECTED", hasCredential: false })],
      { deleteCount: 0 });
    const svc = new ConnectionsService(h.repo, {});
    const out = await svc.revoke(SA, "conn-1", {});
    expect(out.providerRevocationPlan.providerAction).toBe("NOT_NEEDED_NO_CREDENTIAL");
    expect(out.providerRevocationPlan.localCredentialDeleted).toBe(false);
    expect(h.outbox).toHaveLength(0);
    expect(JSON.stringify(h.audits)).toContain('"credentialDeleted":false');
  });

  it("token delete mismatch aborts revoke (no audit/outbox, no fake success)", async () => {
    const h = harness([row()], { deleteCount: 0 });
    const svc = new ConnectionsService(h.repo, {});
    await expect(svc.revoke(SA, "conn-1", {}))
      .rejects.toMatchObject({ httpStatus: 409 });
    expect(h.audits).toHaveLength(0);
    expect(h.outbox).toHaveLength(0);
  });

  it("outbox failure fails the revoke closed (same tx)", async () => {
    const h = harness([row()], { failOutbox: true });
    const svc = new ConnectionsService(h.repo, {});
    await expect(svc.revoke(SA, "conn-1", {})).rejects.toThrow(/outbox/);
    expect(h.audits).toHaveLength(0);
  });

  it("idempotent replay reports original facts, no second outbox/audit; different reason conflicts", async () => {
    const r = row({
      providerVerifiedAt: new Date(), verifiedExternalAccountId: "act_secret_roster",
    });
    const h = harness([r]);
    const svc = new ConnectionsService(h.repo, {});
    await svc.revoke(SA, "conn-1", { reason: "offboard", idempotencyKey: "revoke-key-0002" });
    const replay = await svc.revoke(SA, "conn-1",
      { reason: "offboard", idempotencyKey: "revoke-key-0002" });
    expect(replay.replayed).toBe(true);
    // Not "nothing to revoke": original credential WAS deleted locally,
    // provider side still unproven.
    expect(replay.providerRevocationPlan.providerAction).toBe("MANUAL_PROVIDER_CONSOLE");
    expect(replay.providerRevocationPlan.wasProviderVerified).toBe(true);
    expect(replay.providerRevocationPlan.providerRevoked).toBe(false);
    expect(h.outbox).toHaveLength(1);
    expect(h.audits.filter((a) => a.action === "CONNECTION_REVOKED")).toHaveLength(1);
    await expect(svc.revoke(SA, "conn-1",
      { reason: "different", idempotencyKey: "revoke-key-0002" }))
      .rejects.toMatchObject({ httpStatus: 409 });
  });

  it("already-disconnected repeat never claims nothing-to-revoke / providerRevoked", async () => {
    const h = harness([row({ state: "DISCONNECTED", hasCredential: false })],
      { deleteCount: 0 });
    const svc = new ConnectionsService(h.repo, {});
    const out = await svc.revoke(SA, "conn-1", {});
    expect(out.providerRevocationPlan.providerRevoked).toBe(false);
    expect(out.providerRevocation).toMatch(/not proven/);
    expect(h.outbox).toHaveLength(0);
  });

  it("outbox event builder is secret-free and version-pinned", () => {
    const plan = planProviderRevocation(
      { type: "RAZORPAY", hadCredential: true, wasProviderVerified: false });
    const ev = buildProviderRevokeOutboxEvent(
      { connectionId: "c9", tenantId: null, slotVersion: 7, plan });
    expect(ev.dedupeKey).toBe("connection-provider-revoke:c9:v7");
    expect(ev.payload.contractMode).toBe("manual_console_only");
    expect(JSON.stringify(ev)).not.toMatch(/token|secret|credential/i);
  });

  it("notification outbox processor excludes provider-revoke events", () => {
    const src = readFileSync(join(__dirname,
      "../src/notifications/notifications.service.ts"), "utf8");
    expect(src).toContain("eventType: { not: PROVIDER_REVOKE_OUTBOX_EVENT }");
  });
});
