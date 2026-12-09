// R34-E: SA read audit/alerts, provider-revoke plan, partial-unique
// migration shape, craft pagination contract. Fakes only, no DB.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateSaReadBurst } from "../src/audit/sa-read-audit";
import { ConnectionsService } from "../src/connections/connections.service";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "../src/connections/connections-repository";
import { planProviderRevocation } from "../src/connections/provider-revoke";
import { CraftService, type CraftActor } from "../src/craft/craft.service";
import type { CraftRepository, CraftRow } from "../src/craft/craft-repository";
import { ALERT_RULES } from "../src/common/observability/alert-rules";

const SA = {
  id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"],
  authTimeSec: Math.floor(Date.now() / 1000),
};
const row = (over: Partial<ConnectionRow> = {}): ConnectionRow => ({
  id: "conn-1", tenantId: "tenant-1", type: "META",
  externalAccountId: "act_secret_roster", state: "PENDING_APPROVAL",
  label: "Client Meta", scopes: ["ads_read"], connectedById: null,
  lastSyncAt: null, tokenExpiresAt: null, tokenExpiryNote: null,
  lastError: null, quotaUsedPct: null, version: 1,
  createdAt: new Date(), updatedAt: new Date(), hasCredential: true, ...over,
});

function fakeRepo(rows: ConnectionRow[], audits: { action: string; detail?: unknown }[],
  failAudit = false): ConnectionsRepository {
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
    deleteToken: async () => 1,
    enqueueProviderRevokeOutbox: async () => ({ duplicate: false }),
    findAudit: async () => null,
    appendAudit: async (action, opts) => {
      if (failAudit) throw new Error("audit chain unavailable");
      audits.push({ action, detail: opts.detail });
    },
  };
  return { run: (fn) => fn(tx) };
}

describe("R34-E SA read audit", () => {
  it("list+get audited, detail carries no account id/label/scopes", async () => {
    const audits: { action: string; detail?: unknown }[] = [];
    const svc = new ConnectionsService(fakeRepo([row()], audits), {});
    await svc.list(SA, undefined);
    await svc.get(SA, "conn-1");
    expect(audits.map((a) => a.action)).toEqual(["CONNECTION_LIST_READ", "CONNECTION_READ"]);
    const blob = JSON.stringify(audits);
    expect(blob).not.toContain("act_secret_roster");
    expect(blob).not.toContain("Client Meta");
    expect(blob).not.toContain("ads_read");
  });
  it("missing id: opaque 404, no audit oracle row", async () => {
    const audits: { action: string; detail?: unknown }[] = [];
    const svc = new ConnectionsService(fakeRepo([], audits), {});
    await expect(svc.get(SA, "nope")).rejects.toThrow();
    expect(audits).toHaveLength(0);
  });
  it("audit failure fails the read closed", async () => {
    const svc = new ConnectionsService(fakeRepo([row()], [], true), {});
    await expect(svc.list(SA, undefined)).rejects.toThrow(/audit chain/);
    await expect(svc.get(SA, "conn-1")).rejects.toThrow(/audit chain/);
  });
  it("burst evaluator: >20/10m per actor fires, others/old ignored", () => {
    const now = new Date("2026-12-09T10:00:00Z");
    const mk = (n: number, actorId = "sa-1", minsAgo = 1) =>
      Array.from({ length: n }, () => ({
        actorId, action: "CONNECTION_READ",
        createdAt: new Date(now.getTime() - minsAgo * 60_000),
      }));
    expect(evaluateSaReadBurst(mk(20), "sa-1", now).firing).toBe(false);
    expect(evaluateSaReadBurst(mk(21), "sa-1", now).firing).toBe(true);
    expect(evaluateSaReadBurst([...mk(21, "other"), ...mk(21, "sa-1", 30)], "sa-1", now).count).toBe(0);
    const rule = ALERT_RULES.find((r) => r.name === "SaSensitiveReadBurst");
    expect(rule).toMatchObject({ severity: "P2", threshold: 20, signal: "hook-only" });
  });
});

describe("R34-E provider revoke plan (non-OAuth)", () => {
  it("never claims providerRevoked; verified credential warns loudest", () => {
    const verified = planProviderRevocation({ type: "META", hadCredential: true, wasProviderVerified: true });
    expect(verified.providerRevoked).toBe(false);
    expect(verified.providerAction).toBe("MANUAL_PROVIDER_CONSOLE");
    expect(verified.instruction).toMatch(/known live/);
    expect(planProviderRevocation({ type: "META", hadCredential: false, wasProviderVerified: false })
      .providerAction).toBe("NOT_NEEDED_NO_CREDENTIAL");
  });
  it("revoke response+audit carry the plan", async () => {
    const audits: { action: string; detail?: unknown }[] = [];
    const svc = new ConnectionsService(fakeRepo([row()], audits), {});
    const out = await svc.revoke(SA, "conn-1", {});
    expect(out.providerRevocationPlan.providerAction).toBe("MANUAL_PROVIDER_CONSOLE");
    expect(out.providerRevocation).toContain("provider console");
    expect(JSON.stringify(audits)).toContain("MANUAL_PROVIDER_CONSOLE");
  });
});

describe("R34-E partial unique NULL indexes migration", () => {
  const sql = readFileSync(join(__dirname,
    "../../../packages/db/prisma/migrations/20261209070000_r34_partial_unique_null_indexes/migration.sql"), "utf8");
  it("covers Connection/PowerGrant/ClientAssignment/Setting NULL shapes", () => {
    for (const name of [
      "Connection_agency_type_external_key", "Connection_tenant_type_unmapped_key",
      "Connection_agency_type_unmapped_key", "PowerGrant_live_agency_wide_key",
      "ClientAssignment_live_key", "Setting_scope_key_both_null_key",
      "Setting_scope_user_key_agency_null_key", "Setting_scope_agency_key_user_null_key",
    ]) expect(sql).toContain(`CREATE UNIQUE INDEX "${name}"`);
    expect(sql).toContain('"revokedAt" IS NULL');
    expect(sql).toContain('"unassignedAt" IS NULL');
  });
  it("does not index intended-NULL duplicates (invoice drafts)", () => {
    expect(sql).not.toMatch(/CREATE UNIQUE INDEX[^;]*"Invoice"/);
  });
});

describe("R34-E craft pagination contract for UI callers", () => {
  it("listClaims reports hasMore/nextOffset via limit+1 probe", async () => {
    const rows: CraftRow[] = [1, 2, 3].map((n) => ({
      id: `claim-${n}`, tenantId: "t1", version: 1, status: "DRAFT",
      claimType: "RESULT", claimText: `claim ${n}`,
    }));
    const repo: CraftRepository = {
      list: async (_k, _t, limit, offset) => rows.slice(offset, offset + limit),
      get: async () => null,
      create: async (_k, r) => r,
      update: async (_k, _t, _id, patch) => ({ id: "x", tenantId: "t1", ...patch }),
      remove: async () => undefined,
    };
    const actor: CraftActor = {
      id: "sa-1", role: "SUPER_ADMIN", tenantId: null,
      accessibleTenantIds: null, specialistTypes: [], isActive: true,
    } as CraftActor;
    const svc = new CraftService(repo);
    const page1 = await svc.listClaims(actor, "t1", 2, 0);
    expect(page1.items).toHaveLength(2);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextOffset).toBe(2);
    const page2 = await svc.listClaims(actor, "t1", 2, page1.nextOffset ?? 0);
    expect(page2.items).toHaveLength(1);
    expect(page2.hasMore).toBe(false);
    expect(page2.nextOffset).toBeNull();
  });
});
