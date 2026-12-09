// R33-A step-up MFA for connections (R32-E S1). Fake repo/store only —
// no live Keycloak, no hardware key, no DB. Laws: a stolen SA bearer
// without FRESH hardware MFA (amr hwk + auth_time <=10min, verified
// token only) cannot create a slot, store a credential, remap
// externalAccountId, widen scopes, revoke, or start/complete OAuth.
// Fail-closed: absent/stale/non-hardware amr = 403
// STEP_UP_HARDWARE_MFA_REQUIRED, no state change, no audit success row,
// OAuth state not consumed. Preview/non-SA denied even with hwk.
// Reads + label-only edit + honest test-slot stay ungated (documented).
import { randomBytes } from "node:crypto";
import { ConnectionsController } from "../src/connections/connections.controller";
import {
  ConnectionsService, type ConnectionsActor,
} from "../src/connections/connections.service";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "../src/connections/connections-repository";
import {
  OAuthFlowService, type OAuthPendingStore, type OAuthSlotRef,
  type PendingAuthorization,
} from "../src/connections/oauth/oauth.service";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";

const KEY = randomBytes(32).toString("base64");
const SECRET = "provider-secret-value-123456";
const nowSec = () => Math.floor(Date.now() / 1000);
const actor = (over: Record<string, unknown> = {}): ConnectionsActor =>
  ({ id: "sa-1", role: "SUPER_ADMIN", ...over } as ConnectionsActor);
const SA_HW = () => actor({ authMethods: ["pwd", "hwk"], authTimeSec: nowSec() - 30 });
const SA_NO = () => actor({ authMethods: ["pwd"], authTimeSec: nowSec() - 30 });
const STEP_UP = { httpStatus: 403, reason: "STEP_UP_HARDWARE_MFA_REQUIRED" };

interface AuditRec { action: string; eventId?: string; detail?: unknown }

class FakeRepo implements ConnectionsRepository {
  rows: ConnectionRow[] = [];
  tokens = new Map<string, { tenantId: string | null }>();
  audits: AuditRec[] = [];
  private seq = 0;
  async run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T> { return fn(this.tx()); }
  private withCred = (r: ConnectionRow): ConnectionRow =>
    ({ ...r, hasCredential: this.tokens.has(r.id) });
  private tx(): ConnectionsTx {
    return {
      lock: async () => undefined,
      findTenant: async (id) => ({ id, status: "ACTIVE" }),
      list: async (tenantId) => this.rows
        .filter((r) => tenantId === undefined || r.tenantId === tenantId).map(this.withCred),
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
          version: 1, createdAt: new Date(), updatedAt: new Date(), hasCredential: false,
        };
        this.rows.push(row);
        return { ...row };
      },
      updateSlot: async (id, tenantId, data, expectedVersion) => {
        const r = this.rows.find((x) => x.id === id && x.tenantId === tenantId
          && (expectedVersion === undefined || x.version === expectedVersion));
        if (!r) return null;
        Object.assign(r, data, { version: r.version + 1, updatedAt: new Date() });
        return this.withCred(r);
      },
      upsertToken: async (connectionId, tenantId) => {
        this.tokens.set(connectionId, { tenantId });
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
        return a ? { eventId, targetId: (a as { targetId?: string }).targetId ?? null, detail: a.detail } : null;
      },
      appendAudit: async (action, opts) => {
        this.audits.push({ action, eventId: opts.eventId, detail: opts.detail,
          ...({ targetId: opts.targetId } as object) });
      },
    };
  }
}

const svc = (repo: FakeRepo) => new ConnectionsService(repo, { TOKEN_ENCRYPTION_KEY: KEY });
const createBody = (over: Record<string, unknown> = {}) => ({
  tenantId: "tenant-1", type: "META", externalAccountId: "act_111",
  label: "Meta ads", scopes: ["ads_read"], idempotencyKey: "create-key-0001", ...over,
});
async function seeded() {
  const repo = new FakeRepo();
  const s = svc(repo);
  const { slot } = await s.create(SA_HW(), createBody());
  return { repo, s, slot };
}

describe("R33-A step-up: create", () => {
  it.each([
    { name: "no amr at all", mk: () => actor() },
    { name: "pwd only", mk: SA_NO },
    { name: "otp is not hardware", mk: () => actor({ authMethods: ["pwd", "otp"], authTimeSec: nowSec() }) },
    { name: "hwk but stale auth_time (11 min)", mk: () => actor({ authMethods: ["hwk"], authTimeSec: nowSec() - 660 }) },
    { name: "hwk but missing auth_time", mk: () => actor({ authMethods: ["hwk"], authTimeSec: null }) },
    { name: "hwk but auth_time far future", mk: () => actor({ authMethods: ["hwk"], authTimeSec: nowSec() + 3600 }) },
    { name: "acr-style level is not amr", mk: () => actor({ authMethods: [], authTimeSec: nowSec() }) },
  ])("denies create: $name — nothing created, no audit", async ({ mk }) => {
    const repo = new FakeRepo();
    await expect(svc(repo).create(mk(), createBody())).rejects.toMatchObject(STEP_UP);
    expect(repo.rows).toHaveLength(0);
    expect(repo.audits).toHaveLength(0);
  });

  it("fresh hwk creates; audit marks step-up, carries no secret/amr detail", async () => {
    const { repo, slot } = await seeded();
    expect(slot.status).toBe("setup_pending");
    const audit = repo.audits.find((a) => a.action === "CONNECTION_SLOT_CREATED");
    expect(audit?.detail).toMatchObject({ stepUpVerified: true });
    expect(JSON.stringify(repo.audits)).not.toContain("hwk");
  });

  it("preview and non-SA denied even with fresh hwk", async () => {
    const repo = new FakeRepo();
    const s = svc(repo);
    await expect(s.create(actor({ isPreview: true, authMethods: ["hwk"], authTimeSec: nowSec() }),
      createBody())).rejects.toMatchObject({ httpStatus: 403 });
    await expect(s.create(actor({ role: "ADMIN", authMethods: ["hwk"], authTimeSec: nowSec() }),
      createBody())).rejects.toMatchObject({ httpStatus: 403 });
    expect(repo.rows).toHaveLength(0);
  });

  it("idempotent create replay also requires step-up (no free confirmation)", async () => {
    const { s } = await seeded();
    await expect(s.create(SA_NO(), createBody())).rejects.toMatchObject(STEP_UP);
    await expect(s.create(SA_HW(), createBody())).resolves.toMatchObject({ replayed: true });
  });
});

describe("R33-A step-up: credential / remap / scopes / revoke (S1 chain)", () => {
  it("storeCredential denied without fresh hwk; token + state untouched; error leaks no secret", async () => {
    const { repo, s, slot } = await seeded();
    const err = await s.storeCredential(SA_NO(), slot.id,
      { credential: SECRET, idempotencyKey: "cred-key-0001" }).catch((e) => e);
    expect(err).toMatchObject(STEP_UP);
    expect(String(err.message)).not.toContain(SECRET);
    expect(repo.tokens.size).toBe(0);
    expect(repo.rows[0].state).toBe("NOT_CONNECTED");
    expect(JSON.stringify(repo.audits)).not.toContain(SECRET);
  });

  it("fresh hwk stores credential (PENDING, not CONNECTED); replay without hwk denied", async () => {
    const { repo, s, slot } = await seeded();
    const out = await s.storeCredential(SA_HW(), slot.id,
      { credential: SECRET, idempotencyKey: "cred-key-0001" });
    expect(out.slot.status).toBe("setup_pending");
    expect(out.slot.providerVerified).toBe(false);
    const audit = repo.audits.find((a) => a.action === "CONNECTION_CREDENTIAL_STORED");
    expect(audit?.detail).toMatchObject({ stepUpVerified: true });
    expect(JSON.stringify(repo.audits)).not.toContain(SECRET);
    await expect(s.storeCredential(SA_NO(), slot.id,
      { credential: SECRET, idempotencyKey: "cred-key-0001" })).rejects.toMatchObject(STEP_UP);
  });

  it("remap externalAccountId and scopes change denied without hwk; label-only allowed", async () => {
    const { repo, s, slot } = await seeded();
    await expect(s.update(SA_NO(), slot.id, { externalAccountId: "act_999" }))
      .rejects.toMatchObject(STEP_UP);
    await expect(s.update(SA_NO(), slot.id, { scopes: ["ads_management"] }))
      .rejects.toMatchObject(STEP_UP);
    expect(repo.rows[0].externalAccountId).toBe("act_111");
    expect(repo.rows[0].scopes).toEqual(["ads_read"]);
    const labelled = await s.update(SA_NO(), slot.id, { label: "Renamed" });
    expect(labelled.label).toBe("Renamed");
    const remapped = await s.update(SA_HW(), slot.id, { externalAccountId: "act_999" });
    expect(remapped.externalAccountId).toBe("act_999");
    const audit = repo.audits.filter((a) => a.action === "CONNECTION_SLOT_UPDATED").at(-1);
    expect(audit?.detail).toMatchObject({ stepUpVerified: true });
  });

  it("full S1 chain blocked at every step for stolen bearer; revoke needs hwk, incl. replay", async () => {
    const { repo, s, slot } = await seeded();
    await s.storeCredential(SA_HW(), slot.id, { credential: SECRET });
    // Stolen bearer: revoke -> remap -> store new credential. All denied.
    await expect(s.revoke(SA_NO(), slot.id, {})).rejects.toMatchObject(STEP_UP);
    await expect(s.update(SA_NO(), slot.id, { externalAccountId: "act_evil" }))
      .rejects.toMatchObject(STEP_UP);
    await expect(s.storeCredential(SA_NO(), slot.id, { credential: "attacker-credential-1" }))
      .rejects.toMatchObject(STEP_UP);
    expect(repo.tokens.size).toBe(1);
    expect(repo.rows[0].externalAccountId).toBe("act_111");
    const out = await s.revoke(SA_HW(), slot.id, { idempotencyKey: "revoke-key-01" });
    expect(out.slot.status).toBe("revoked");
    const audit = repo.audits.find((a) => a.action === "CONNECTION_REVOKED");
    expect(audit?.detail).toMatchObject({ stepUpVerified: true });
    await expect(s.revoke(SA_NO(), slot.id, { idempotencyKey: "revoke-key-01" }))
      .rejects.toMatchObject(STEP_UP);
  });

  it("reads + honest test-slot stay ungated for SA (no state/secret exposure)", async () => {
    const { s, slot } = await seeded();
    await expect(s.list(SA_NO(), undefined)).resolves.toMatchObject({ counts: { total: 1 } });
    await expect(s.get(SA_NO(), slot.id)).resolves.toMatchObject({ id: slot.id });
    await expect(s.testSlot(SA_NO(), slot.id)).resolves.toMatchObject({ result: "NOT_CONNECTED" });
  });
});

describe("R33-A step-up: OAuth start/complete", () => {
  const REDIRECT = "https://os.example.test/api/admin/connections/oauth/callback";
  const SLOT: OAuthSlotRef = {
    id: "conn-1", tenantId: "tenant-1", type: "GA4", externalAccountId: "properties/123",
  };
  const ENV = {
    TOKEN_ENCRYPTION_KEY: KEY,
    GOOGLE_OAUTH_CLIENT_ID: "client-id-123",
    GOOGLE_OAUTH_CLIENT_SECRET: "client-secret-value",
    OAUTH_REDIRECT_URI_ALLOWLIST: REDIRECT,
  };
  class FakeStore implements OAuthPendingStore {
    records = new Map<string, PendingAuthorization>();
    creates = 0; consumes = 0;
    async create(r: PendingAuthorization) { this.creates += 1; this.records.set(r.stateHash, r); }
    async consumeByStateHash(h: string) {
      this.consumes += 1;
      const r = this.records.get(h) ?? null;
      this.records.delete(h);
      return r;
    }
  }

  it("start denied without fresh hwk before any pending state exists", async () => {
    const store = new FakeStore();
    const s = new OAuthFlowService(ENV, store);
    await expect(s.start(SA_NO(), SLOT, { redirectUri: REDIRECT })).rejects.toMatchObject(STEP_UP);
    expect(store.creates).toBe(0);
    const out = await s.start(SA_HW(), SLOT, { redirectUri: REDIRECT });
    expect(out.status).toBe("NOT_CONNECTED");
    expect(out.audit.detail).toMatchObject({ stepUpVerified: true });
    expect(JSON.stringify(out.audit)).not.toContain("client-secret-value");
  });

  it("complete denied without fresh hwk BEFORE consuming state (not burned)", async () => {
    const store = new FakeStore();
    const s = new OAuthFlowService(ENV, store);
    const started = await s.start(SA_HW(), SLOT, { redirectUri: REDIRECT });
    const state = new URL(started.authorizationUrl).searchParams.get("state") as string;
    await expect(s.complete(SA_NO(), SLOT, { code: "auth-code-123456", state }))
      .rejects.toMatchObject(STEP_UP);
    expect(store.consumes).toBe(0);
    expect(store.records.size).toBe(1); // legitimate SA can still complete
  });
});

describe("R33-A step-up: controller actor plumbing (guard ctx -> service)", () => {
  const ctx = (over: Partial<TenantContext>): TenantContext => ({
    userId: "sa-1", keycloakId: "kc-sa-1", role: "SUPER_ADMIN", tenantId: null,
    accessibleTenantIds: null, isActive: true, authMethods: ["pwd"], authTimeSec: nowSec(),
    ...over,
  });
  it("ctx without hwk denied; ctx with fresh hwk allowed; preview ctx denied", async () => {
    const repo = new FakeRepo();
    const c = new ConnectionsController(svc(repo));
    await expect(tenantContextStorage.run(ctx({}), () => c.create(createBody())))
      .rejects.toMatchObject({ status: 403 });
    expect(repo.rows).toHaveLength(0);
    const out = await tenantContextStorage.run(
      ctx({ authMethods: ["pwd", "hwk"] }), () => c.create(createBody()));
    expect(out.slot.status).toBe("setup_pending");
    await expect(tenantContextStorage.run(
      ctx({ isPreview: true, authMethods: [], authTimeSec: null,
        previewExpiresAt: new Date(Date.now() + 60_000) }),
      () => c.revoke(out.slot.id, {}))).rejects.toMatchObject({ status: 403 });
  });
});
