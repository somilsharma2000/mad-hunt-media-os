// R31-A connections backend tests. Fake repository only — no DB.
// Laws: SA-only every op; slot tenant/type immutable + writes pinned;
// no fake connected (credential => PENDING_APPROVAL/setup_pending);
// secrets encrypted, never returned/audited; vault gate honest 503;
// idempotent create/credential/revoke; test-slot NOT_CONNECTED.
import { randomBytes } from "node:crypto";
import { ROLES_KEY } from "../src/auth/roles.decorator";
import { ConnectionsController } from "../src/connections/connections.controller";
import {
  ConnectionsService, deriveStatus, type ConnectionsActor,
} from "../src/connections/connections.service";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "../src/connections/connections-repository";
import { TokenEncryption, tokenAadContext } from "../src/security/token-encryption";

const SA: ConnectionsActor = { id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"], authTimeSec: Math.floor(Date.now() / 1000) };
const KEY = randomBytes(32).toString("base64");
const SECRET = "sk-live-super-secret-value-1234567890";

interface AuditRec {
  action: string; eventId?: string; tenantId?: string | null;
  targetId?: string; detail?: unknown; before?: unknown; after?: unknown;
}

class FakeRepo implements ConnectionsRepository {
  tenants = new Set(["tenant-1", "tenant-2"]);
  rows: ConnectionRow[] = [];
  tokens = new Map<string, { tenantId: string | null; ciphertext: Buffer; nonce: Buffer }>();
  audits: AuditRec[] = [];
  updatePins: { id: string; tenantId: string | null }[] = [];
  private seq = 0;

  async run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T> {
    const snap = structuredClone({
      rows: this.rows, audits: this.audits,
      tokens: [...this.tokens].map(([k, v]) => [k, {
        tenantId: v.tenantId,
        ciphertext: v.ciphertext.toString("base64"),
        nonce: v.nonce.toString("base64"),
      }]),
    });
    try {
      return await fn(this.tx());
    } catch (e) {
      this.rows = snap.rows; this.audits = snap.audits;
      this.tokens = new Map((snap.tokens as [string, { tenantId: string | null; ciphertext: string; nonce: string }][])
        .map(([k, v]) => [k, {
          tenantId: v.tenantId,
          ciphertext: Buffer.from(v.ciphertext, "base64"),
          nonce: Buffer.from(v.nonce, "base64"),
        }]));
      throw e;
    }
  }

  private withCred = (r: ConnectionRow): ConnectionRow =>
    ({ ...r, hasCredential: this.tokens.has(r.id) });

  private tx(): ConnectionsTx {
    return {
      lock: async () => undefined,
      findTenant: async (id) => this.tenants.has(id) ? { id, status: "ACTIVE" } : null,
      list: async (tenantId) => this.rows
        .filter((r) => tenantId === undefined || r.tenantId === tenantId)
        .map(this.withCred),
      findById: async (id) => {
        const r = this.rows.find((x) => x.id === id);
        return r ? this.withCred(r) : null;
      },
      findSlot: async (tenantId, type, externalAccountId) => {
        const r = this.rows.find((x) => x.tenantId === tenantId
          && x.type === type && x.externalAccountId === externalAccountId);
        return r ? this.withCred(r) : null;
      },
      createSlot: async (data) => {
        const row: ConnectionRow = {
          id: `conn-${++this.seq}`, ...data, state: "NOT_CONNECTED",
          connectedById: null, lastSyncAt: null, tokenExpiresAt: null,
          tokenExpiryNote: null, lastError: null, quotaUsedPct: null,
          version: 1, createdAt: new Date(), updatedAt: new Date(),
          hasCredential: false,
        };
        this.rows.push(row);
        return { ...row };
      },
      updateSlot: async (id, tenantId, data, expectedVersion) => {
        this.updatePins.push({ id, tenantId });
        const r = this.rows.find((x) => x.id === id && x.tenantId === tenantId
          && (expectedVersion === undefined || x.version === expectedVersion));
        if (!r) return null;
        Object.assign(r, data, { version: r.version + 1, updatedAt: new Date() });
        return this.withCred(r);
      },
      upsertToken: async (connectionId, tenantId, ciphertext, nonce) => {
        this.tokens.set(connectionId, { tenantId, ciphertext, nonce });
      },
      deleteToken: async (connectionId, tenantId) => {
        const t = this.tokens.get(connectionId);
        if (!t || t.tenantId !== tenantId) return 0;
        this.tokens.delete(connectionId);
        return 1;
      },
      enqueueProviderRevokeOutbox: async () => ({ duplicate: false }),
      findAudit: async (eventId) => {
        const a = this.audits.find((x) => x.eventId === eventId);
        return a ? { eventId, targetId: a.targetId ?? null, detail: a.detail } : null;
      },
      appendAudit: async (action, opts) => {
        this.audits.push({
          action, eventId: opts.eventId, tenantId: opts.tenantId,
          targetId: opts.targetId, detail: opts.detail,
          before: opts.before, after: opts.after,
        });
      },
    };
  }
}

const svc = (repo: FakeRepo, env: Record<string, string | undefined> = { TOKEN_ENCRYPTION_KEY: KEY }) =>
  new ConnectionsService(repo, env);

const createBody = (over: Record<string, unknown> = {}) => ({
  tenantId: "tenant-1", type: "META", externalAccountId: "act_111",
  label: "Meta ads", scopes: ["ads_read"], idempotencyKey: "create-key-0001",
  ...over,
});

describe("R31-A connections: SA-only + catalogue", () => {
  it("controller declares SUPER_ADMIN only", () => {
    expect(Reflect.getMetadata(ROLES_KEY, ConnectionsController)).toEqual(["SUPER_ADMIN"]);
  });

  it("every operation denies non-SA, preview, and inactive actors", async () => {
    const repo = new FakeRepo();
    const s = svc(repo);
    const { slot } = await s.create(SA, createBody());
    for (const actor of [
      { id: "a", role: "ADMIN" }, { id: "t", role: "TEAM" },
      { id: "c", role: "CLIENT" }, { id: "am", role: "ACCOUNT_MANAGER" },
      { id: "sa", role: "SUPER_ADMIN", isPreview: true },
      { id: "sa", role: "SUPER_ADMIN", isActive: false },
    ] as ConnectionsActor[]) {
      await expect(s.list(actor, undefined)).rejects.toMatchObject({ httpStatus: 403 });
      await expect(s.get(actor, slot.id)).rejects.toMatchObject({ httpStatus: 403 });
      await expect(s.create(actor, createBody({ idempotencyKey: "k-12345678" })))
        .rejects.toMatchObject({ httpStatus: 403 });
      await expect(s.update(actor, slot.id, { label: "x" })).rejects.toMatchObject({ httpStatus: 403 });
      await expect(s.storeCredential(actor, slot.id, { credential: SECRET }))
        .rejects.toMatchObject({ httpStatus: 403 });
      await expect(s.revoke(actor, slot.id, {})).rejects.toMatchObject({ httpStatus: 403 });
      await expect(s.testSlot(actor, slot.id)).rejects.toMatchObject({ httpStatus: 403 });
    }
    expect(repo.tokens.size).toBe(0);
  });

  it("list exposes the 17 existing types, slot counts, encryption gate", async () => {
    const repo = new FakeRepo();
    const s = svc(repo, {}); // no vault key
    await s.create(SA, createBody());
    await s.create(SA, createBody({
      tenantId: null, type: "RAZORPAY", externalAccountId: null,
      idempotencyKey: "create-key-0002",
    }));
    const out = await s.list(SA, undefined);
    expect(out.types).toHaveLength(17);
    expect(out.types).toEqual(expect.arrayContaining(
      ["META", "INSTAGRAM", "GOOGLE_ADS", "GA4", "WHATSAPP", "RAZORPAY", "DRIVE", "CALENDAR"]));
    expect(out.counts).toEqual({ total: 2, setup_pending: 2, connected: 0, revoked: 0, error: 0 });
    expect(out.encryption.state).toBe("NOT_CONFIGURED");
    expect((await s.list(SA, null)).slots).toHaveLength(1);
    expect((await s.list(SA, "tenant-1")).slots[0].scope).toBe("client");
    expect((await s.list(SA, "tenant-2")).slots).toHaveLength(0);
  });
});

describe("R31-A connections: create / idempotency / pinning", () => {
  it("creates setup_pending slot; explicit tenant, known type, known client required", async () => {
    const s = svc(new FakeRepo());
    const { slot, replayed } = await s.create(SA, createBody());
    expect(replayed).toBe(false);
    expect(slot).toMatchObject({
      status: "setup_pending", state: "NOT_CONNECTED",
      credentialStored: false, providerVerified: false, tenantId: "tenant-1",
    });
    await expect(s.create(SA, createBody({ tenantId: undefined, idempotencyKey: "k-22222222" })))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(s.create(SA, createBody({ type: "TIKTOK", idempotencyKey: "k-33333333" })))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(s.create(SA, createBody({ tenantId: "tenant-unknown", idempotencyKey: "k-44444444" })))
      .rejects.toMatchObject({ httpStatus: 404, message: "Not found" });
  });

  it("no request field can fake connected/state/tenant move", async () => {
    const s = svc(new FakeRepo());
    const { slot } = await s.create(SA, createBody());
    await expect(s.create(SA, createBody({ state: "CONNECTED", idempotencyKey: "k-55555555" })))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(s.update(SA, slot.id, { status: "connected" }))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(s.update(SA, slot.id, { tenantId: "tenant-2", label: "moved" }))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(s.update(SA, slot.id, { type: "GA4", label: "moved" }))
      .rejects.toMatchObject({ httpStatus: 400 });
    expect((await s.get(SA, slot.id)).tenantId).toBe("tenant-1");
  });

  it("idempotent replay + key-reuse conflict + natural dupe rules", async () => {
    const repo = new FakeRepo();
    const s = svc(repo);
    const first = await s.create(SA, createBody());
    const replay = await s.create(SA, createBody());
    expect(replay).toMatchObject({ replayed: true, slot: { id: first.slot.id } });
    await expect(s.create(SA, createBody({ label: "different" })))
      .rejects.toMatchObject({ httpStatus: 409 });
    const natural = await s.create(SA, createBody({ idempotencyKey: "create-key-9999" }));
    expect(natural).toMatchObject({ replayed: true, slot: { id: first.slot.id } });
    await expect(s.create(SA, createBody({ idempotencyKey: "create-key-8888", label: "other" })))
      .rejects.toMatchObject({ httpStatus: 409 });
    expect(repo.rows).toHaveLength(1);
    // Same type+account under another client is a different slot (no mix).
    const other = await s.create(SA, createBody({
      tenantId: "tenant-2", idempotencyKey: "create-key-7777",
    }));
    expect(other.slot.id).not.toBe(first.slot.id);
    expect(other.slot.tenantId).toBe("tenant-2");
  });

  it("update is version-checked and pinned to the slot tenant", async () => {
    const repo = new FakeRepo();
    const s = svc(repo);
    const { slot } = await s.create(SA, createBody());
    const updated = await s.update(SA, slot.id, { label: "Renamed", expectedVersion: 1 });
    expect(updated).toMatchObject({ label: "Renamed", version: 2 });
    expect(repo.updatePins.at(-1)).toEqual({ id: slot.id, tenantId: "tenant-1" });
    await expect(s.update(SA, slot.id, { label: "stale", expectedVersion: 1 }))
      .rejects.toMatchObject({ httpStatus: 409 });
    await expect(s.get(SA, "conn-missing")).rejects.toMatchObject({ httpStatus: 404 });
  });
});

describe("R31-A connections: credential vault gate + encryption", () => {
  it("absent/malformed TOKEN_ENCRYPTION_KEY = honest 503, nothing stored", async () => {
    for (const env of [{}, { TOKEN_ENCRYPTION_KEY: "not-a-key" }]) {
      const repo = new FakeRepo();
      const s = svc(repo, env);
      const { slot } = await s.create(SA, createBody());
      await expect(s.storeCredential(SA, slot.id, { credential: SECRET }))
        .rejects.toMatchObject({ httpStatus: 503, reason: "TOKEN_ENCRYPTION_NOT_CONFIGURED" });
      expect(repo.tokens.size).toBe(0);
      expect((await s.get(SA, slot.id)).status).toBe("setup_pending");
    }
  });

  it("stores ciphertext only, AAD-bound to connection+tenant, never claims connected", async () => {
    const repo = new FakeRepo();
    const s = svc(repo);
    const { slot } = await s.create(SA, createBody());
    const out = await s.storeCredential(SA, slot.id, {
      credential: SECRET, idempotencyKey: "cred-key-0001",
    });
    expect(out.slot).toMatchObject({
      status: "setup_pending", state: "PENDING_APPROVAL",
      credentialStored: true, providerVerified: false,
    });
    const stored = repo.tokens.get(slot.id);
    expect(stored?.tenantId).toBe("tenant-1");
    expect(stored?.ciphertext.includes(Buffer.from(SECRET))).toBe(false);
    const enc = TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: KEY });
    expect(enc.decrypt(stored!, tokenAadContext(slot.id, "tenant-1"))).toBe(SECRET);
    expect(() => enc.decrypt(stored!, tokenAadContext(slot.id, "tenant-2"))).toThrow();
    // Secret appears in NO response and NO audit record (not even hashed field).
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(repo.audits)).not.toContain(SECRET);
    expect(JSON.stringify(repo.audits)).not.toContain("act_111");
    // R33-B: replay same key+same credential = replayed; different
    // credential under same key = 409, stored credential untouched.
    const before = stored?.ciphertext.toString("base64");
    const replay = await s.storeCredential(SA, slot.id, {
      credential: SECRET, idempotencyKey: "cred-key-0001",
    });
    expect(replay.replayed).toBe(true);
    await expect(s.storeCredential(SA, slot.id, {
      credential: "another-secret-value-9999", idempotencyKey: "cred-key-0001",
    })).rejects.toMatchObject({ httpStatus: 409 });
    expect(repo.tokens.get(slot.id)?.ciphertext.toString("base64")).toBe(before);
  });

  it("external account remap blocked while credential stored; allowed after revoke", async () => {
    const s = svc(new FakeRepo());
    const { slot } = await s.create(SA, createBody());
    await s.storeCredential(SA, slot.id, { credential: SECRET });
    await expect(s.update(SA, slot.id, { externalAccountId: "act_222" }))
      .rejects.toMatchObject({ httpStatus: 409, reason: "CONNECTION_REMAP_BLOCKED" });
    await s.revoke(SA, slot.id, {});
    const remapped = await s.update(SA, slot.id, { externalAccountId: "act_222" });
    expect(remapped.externalAccountId).toBe("act_222");
  });
});

describe("R31-A connections: revoke + test-slot honesty", () => {
  it("revoke deletes token, status revoked, replay idempotent, provider note honest", async () => {
    const repo = new FakeRepo();
    const s = svc(repo);
    const { slot } = await s.create(SA, createBody());
    await s.storeCredential(SA, slot.id, { credential: SECRET });
    const out = await s.revoke(SA, slot.id, { idempotencyKey: "revoke-key-01" });
    expect(out.slot).toMatchObject({ status: "revoked", state: "DISCONNECTED", credentialStored: false });
    expect(out.providerRevocation).toContain("not connected yet");
    expect(repo.tokens.size).toBe(0);
    const replay = await s.revoke(SA, slot.id, { idempotencyKey: "revoke-key-01" });
    expect(replay.replayed).toBe(true);
    const again = await s.revoke(SA, slot.id, {});
    expect(again.replayed).toBe(true);
    expect(repo.audits.filter((a) => a.action === "CONNECTION_REVOKED")).toHaveLength(1);
  });

  it("test-slot always NOT_CONNECTED with precise reason, state untouched", async () => {
    const s = svc(new FakeRepo());
    const { slot } = await s.create(SA, createBody());
    const noCred = await s.testSlot(SA, slot.id);
    expect(noCred.result).toBe("NOT_CONNECTED");
    expect(noCred.reason).toContain("No credential stored");
    await s.storeCredential(SA, slot.id, { credential: SECRET });
    const withCred = await s.testSlot(SA, slot.id);
    expect(withCred.result).toBe("NOT_CONNECTED");
    expect(withCred.reason).toContain("no verified provider adapter");
    expect(withCred.slot.state).toBe("PENDING_APPROVAL");
    expect(withCred.slot.status).toBe("setup_pending");
  });

  it("deriveStatus mapping is honest for every DB state", () => {
    expect(deriveStatus({ state: "NOT_CONNECTED", hasCredential: false })).toBe("setup_pending");
    expect(deriveStatus({ state: "PENDING_APPROVAL", hasCredential: true })).toBe("setup_pending");
    expect(deriveStatus({ state: "CONNECTED", hasCredential: true })).toBe("connected");
    expect(deriveStatus({ state: "CONNECTED", hasCredential: false })).toBe("error");
    expect(deriveStatus({ state: "EXPIRING_SOON", hasCredential: true })).toBe("connected");
    expect(deriveStatus({ state: "DEGRADED", hasCredential: true })).toBe("error");
    expect(deriveStatus({ state: "DISCONNECTED", hasCredential: false })).toBe("revoked");
  });
});
