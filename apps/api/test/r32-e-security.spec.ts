// R32-E Devil/Guardian negative tests. Fake repository only — no DB.
// Laws under attack: data never mixes between clients; an offboarded
// (frozen) client must not regain a connection slot/credential after the
// R30-C sweep; audit detail must not store secret-shaped string values;
// rate-limit sensitive bucket must not be dodged by path cosmetics.
import { randomBytes } from "node:crypto";
import { ConnectionsService, type ConnectionsActor } from "../src/connections/connections.service";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "../src/connections/connections-repository";
import { buildAuditEntry, redactSecrets } from "../src/audit/audit";
import { classifyRoute } from "../src/security/http-hardening";
import { assertTenantAccess, tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";

const SA: ConnectionsActor = { id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"], authTimeSec: Math.floor(Date.now() / 1000) };
const KEY = randomBytes(32).toString("base64");

class FakeRepo implements ConnectionsRepository {
  tenants = new Map<string, string>([["tenant-1", "ACTIVE"], ["tenant-2", "ACTIVE"]]);
  rows: ConnectionRow[] = [];
  tokens = new Map<string, { tenantId: string | null }>();
  audits: { action: string; eventId?: string; targetId?: string; detail?: unknown }[] = [];
  private seq = 0;
  async run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T> {
    const snap = structuredClone({ rows: this.rows, audits: this.audits, tokens: [...this.tokens] });
    try { return await fn(this.tx()); } catch (e) {
      this.rows = snap.rows; this.audits = snap.audits;
      this.tokens = new Map(snap.tokens as [string, { tenantId: string | null }][]);
      throw e;
    }
  }
  private withCred = (r: ConnectionRow): ConnectionRow => ({ ...r, hasCredential: this.tokens.has(r.id) });
  private tx(): ConnectionsTx {
    return {
      lock: async () => undefined,
      findTenant: async (id) => this.tenants.has(id) ? { id, status: this.tenants.get(id)! } : null,
      list: async (tenantId) => this.rows.filter((r) => tenantId === undefined || r.tenantId === tenantId).map(this.withCred),
      findById: async (id) => { const r = this.rows.find((x) => x.id === id); return r ? this.withCred(r) : null; },
      findSlot: async (tenantId, type, externalAccountId) => {
        const r = this.rows.find((x) => x.tenantId === tenantId && x.type === type && x.externalAccountId === externalAccountId);
        return r ? this.withCred(r) : null;
      },
      createSlot: async (data) => {
        const row: ConnectionRow = {
          id: `conn-${++this.seq}`, ...data, state: "NOT_CONNECTED", connectedById: null,
          lastSyncAt: null, tokenExpiresAt: null, tokenExpiryNote: null, lastError: null,
          quotaUsedPct: null, version: 1, createdAt: new Date(), updatedAt: new Date(), hasCredential: false,
        };
        this.rows.push(row); return { ...row };
      },
      updateSlot: async (id, tenantId, data, expectedVersion) => {
        const r = this.rows.find((x) => x.id === id && x.tenantId === tenantId
          && (expectedVersion === undefined || x.version === expectedVersion));
        if (!r) return null;
        Object.assign(r, data, { version: r.version + 1, updatedAt: new Date() });
        return this.withCred(r);
      },
      upsertToken: async (connectionId, tenantId) => { this.tokens.set(connectionId, { tenantId }); },
      deleteToken: async (connectionId, tenantId) => {
        const t = this.tokens.get(connectionId);
        if (!t || t.tenantId !== tenantId) return 0;
        this.tokens.delete(connectionId); return 1;
      },
      enqueueProviderRevokeOutbox: async () => ({ duplicate: false }),
      findAudit: async (eventId) => {
        const a = this.audits.find((x) => x.eventId === eventId);
        return a ? { eventId, targetId: a.targetId ?? null, detail: a.detail } : null;
      },
      appendAudit: async (action, opts) => {
        this.audits.push({ action, eventId: opts.eventId, targetId: opts.targetId, detail: opts.detail });
      },
    };
  }
}

const svc = (repo: FakeRepo) => new ConnectionsService(repo, { TOKEN_ENCRYPTION_KEY: KEY });
const createBody = (over: Record<string, unknown> = {}) => ({
  tenantId: "tenant-1", type: "META", externalAccountId: "act_111",
  label: "Meta ads", scopes: ["ads_read"], idempotencyKey: "create-key-0001", ...over,
});

describe("R32-E frozen-client resurrection (offboarding sweep must stick)", () => {
  it.each(["OFFBOARDING", "ARCHIVED", "CHURNED"])(
    "create slot for %s client is refused, nothing stored", async (status) => {
      const repo = new FakeRepo(); repo.tenants.set("tenant-1", status);
      await expect(svc(repo).create(SA, createBody())).rejects.toMatchObject({ httpStatus: 409 });
      expect(repo.rows).toHaveLength(0);
    });

  it("credential cannot be re-stored after client is archived post-create", async () => {
    const repo = new FakeRepo(); const s = svc(repo);
    const { slot } = await s.create(SA, createBody());
    repo.tenants.set("tenant-1", "ARCHIVED"); // sweep ran: DISCONNECTED, token deleted
    await expect(s.storeCredential(SA, slot.id, { credential: "provider-token-123456" }))
      .rejects.toMatchObject({ httpStatus: 409 });
    expect(repo.tokens.size).toBe(0);
    expect(repo.rows[0].state).toBe("NOT_CONNECTED");
  });

  it("external-account remap refused for frozen client; label-only edit still allowed", async () => {
    const repo = new FakeRepo(); const s = svc(repo);
    const { slot } = await s.create(SA, createBody());
    repo.tenants.set("tenant-1", "OFFBOARDING");
    await expect(s.update(SA, slot.id, { externalAccountId: "act_999" }))
      .rejects.toMatchObject({ httpStatus: 409 });
    await expect(s.update(SA, slot.id, { label: "renamed" })).resolves.toMatchObject({ label: "renamed" });
  });

  it("agency-level slot (tenantId null) unaffected by client freeze", async () => {
    const repo = new FakeRepo(); const s = svc(repo);
    const { slot } = await s.create(SA, createBody({ tenantId: null, type: "RAZORPAY", externalAccountId: null }));
    await expect(s.storeCredential(SA, slot.id, { credential: "provider-token-123456" }))
      .resolves.toMatchObject({ replayed: false });
  });
});

describe("R32-E cross-tenant negatives", () => {
  it("same external account under two clients = two slots, tokens pinned per tenant", async () => {
    const repo = new FakeRepo(); const s = svc(repo);
    const a = await s.create(SA, createBody());
    const b = await s.create(SA, createBody({ tenantId: "tenant-2", idempotencyKey: "create-key-0002" }));
    expect(a.slot.id).not.toBe(b.slot.id);
    await s.storeCredential(SA, a.slot.id, { credential: "provider-token-aaaaaa" });
    expect(repo.tokens.get(a.slot.id)?.tenantId).toBe("tenant-1");
    expect(repo.tokens.has(b.slot.id)).toBe(false);
    const listB = await s.list(SA, "tenant-2");
    expect(listB.slots.map((x) => x.id)).toEqual([b.slot.id]);
    expect(listB.slots[0].credentialStored).toBe(false);
  });

  it("CLIENT context cannot assert access to another tenant; VENDOR none", () => {
    const ctx = (over: Partial<TenantContext>): TenantContext => ({
      userId: "u1", keycloakId: "k1", role: "CLIENT", tenantId: "tenant-1",
      accessibleTenantIds: ["tenant-1"], ...over,
    });
    tenantContextStorage.run(ctx({}), () => {
      expect(() => assertTenantAccess("tenant-1")).not.toThrow();
      expect(() => assertTenantAccess("tenant-2")).toThrow(/DENIED/);
    });
    tenantContextStorage.run(ctx({ role: "VENDOR", tenantId: null, accessibleTenantIds: [] }), () => {
      expect(() => assertTenantAccess("tenant-1")).toThrow(/DENIED/);
    });
    // Corrupt agency-wide scope on a non-agency role fails closed.
    tenantContextStorage.run(ctx({ role: "TEAM", tenantId: null, accessibleTenantIds: null }), () => {
      expect(() => assertTenantAccess("tenant-1")).toThrow(/DENIED/);
    });
  });
});

describe("R32-E audit secret hygiene", () => {
  it("secret-shaped string values are redacted even under innocent keys", () => {
    const out = redactSecrets({
      note: "rotated token=supersecretvalue123 yesterday",
      auth: `Bearer ${"a".repeat(32)}`,
      plain: "client asked for report",
    }) as Record<string, string>;
    expect(out.note).not.toContain("supersecretvalue123");
    expect(out.auth).not.toContain("a".repeat(32));
    expect(out.plain).toBe("client asked for report");
    const entry = buildAuditEntry({
      actorId: "sa-1", action: "X", detail: { note: "password=hunter2hunter2" },
    });
    expect(JSON.stringify(entry.detail)).not.toContain("hunter2hunter2");
  });
});

describe("R32-E rate-limit sensitive bucket path cosmetics", () => {
  it.each([
    "/api/admin/connections",
    "/api/admin",
    "/api//admin/connections",
    "/api/./admin/connections",
    "/api/x/../admin/connections",
    "/api%2fadmin/connections",
    "/api\\admin\\connections",
    "/api/auth/backchannel-logout",
    "/api/webhooks/razorpay",
  ])("%s is sensitive", (url) => {
    expect(classifyRoute("POST", url)).toBe("sensitive");
  });
  it("general routes stay general; health exempt only exact GET", () => {
    expect(classifyRoute("GET", "/api/domain/clients")).toBe("general");
    expect(classifyRoute("GET", "/api/administrator/x")).toBe("general");
    expect(classifyRoute("GET", "/health")).toBe("exempt");
    expect(classifyRoute("POST", "/health")).toBe("general");
  });
});
