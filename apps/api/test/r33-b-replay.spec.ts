// R33-B credential idempotency replay (R32-E S1) + upsertToken tenant
// pin (R32-E S2). Fake repository only — no DB. The fake applies the
// REAL audit redactor so a fingerprint key-name that redaction would
// blank (credential/token/secret/...) fails here, not in production.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { redactSecrets } from "../src/audit/audit";
import {
  ConnectionsService, type ConnectionsActor,
} from "../src/connections/connections.service";
import {
  planTokenUpsert, type ConnectionRow, type ConnectionsRepository,
  type ConnectionsTx,
} from "../src/connections/connections-repository";
import { TokenEncryption, tokenAadContext } from "../src/security/token-encryption";

// R33-A step-up gate (parallel): mutating ops need fresh hwk MFA.
const SA: ConnectionsActor = {
  id: "sa-1", role: "SUPER_ADMIN", authMethods: ["hwk"],
  get authTimeSec() { return Math.floor(Date.now() / 1000); },
};
const KEY1 = randomBytes(32).toString("base64");
const KEY2 = randomBytes(32).toString("base64");
const CRED_A = "provider-credential-alpha-0001";
const CRED_B = "provider-credential-bravo-0002";

interface AuditRec {
  action: string; eventId?: string; targetId?: string; detail?: unknown;
}

class FakeRepo implements ConnectionsRepository {
  rows: ConnectionRow[] = [];
  tokens = new Map<string, { tenantId: string | null; ciphertext: Buffer; nonce: Buffer }>();
  audits: AuditRec[] = [];

  seed(id: string, tenantId: string | null): ConnectionRow {
    const row: ConnectionRow = {
      id, tenantId, type: "META", externalAccountId: "act_111",
      state: "NOT_CONNECTED", label: null, scopes: [],
      connectedById: null, lastSyncAt: null, tokenExpiresAt: null,
      tokenExpiryNote: null, lastError: null, quotaUsedPct: null,
      version: 1, createdAt: new Date(), updatedAt: new Date(),
      hasCredential: false,
    };
    this.rows.push(row);
    return row;
  }

  async run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T> {
    return fn(this.tx());
  }

  private withCred = (r: ConnectionRow): ConnectionRow =>
    ({ ...r, hasCredential: this.tokens.has(r.id) });

  private tx(): ConnectionsTx {
    return {
      lock: async () => undefined,
      findTenant: async (id) => ({ id, status: "ACTIVE" }),
      list: async () => this.rows.map(this.withCred),
      findById: async (id) => {
        const r = this.rows.find((x) => x.id === id);
        return r ? this.withCred(r) : null;
      },
      findSlot: async () => null,
      createSlot: async () => { throw new Error("unused"); },
      updateSlot: async (id, tenantId, data) => {
        const r = this.rows.find((x) => x.id === id && x.tenantId === tenantId);
        if (!r) return null;
        Object.assign(r, data, { version: r.version + 1 });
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
          action, eventId: opts.eventId, targetId: opts.targetId,
          detail: redactSecrets(opts.detail ?? {}),
        });
      },
    };
  }
}

const svc = (repo: FakeRepo, env: Record<string, string | undefined> = { TOKEN_ENCRYPTION_KEY: KEY1 }) =>
  new ConnectionsService(repo, env);

const decryptStored = (repo: FakeRepo, id: string, tenantId: string | null): string => {
  const t = repo.tokens.get(id);
  if (!t) throw new Error("no token stored");
  return TokenEncryption.fromEnv({ TOKEN_ENCRYPTION_KEY: KEY1 })
    .decrypt({ ciphertext: t.ciphertext, nonce: t.nonce }, tokenAadContext(id, tenantId));
};

describe("R33-B S1: credential replay must verify the credential value", () => {
  it("same key + same slot + DIFFERENT credential = 409, old credential kept", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    const s = svc(repo);
    const first = await s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0001",
    });
    expect(first.replayed).toBe(false);
    const auditsBefore = repo.audits.length;

    await expect(s.storeCredential(SA, "conn-1", {
      credential: CRED_B, idempotencyKey: "cred-key-0001",
    })).rejects.toMatchObject({ httpStatus: 409, reason: "IDEMPOTENCY_KEY" });

    // Rotation must not silently no-op, and the 409 must not overwrite.
    expect(decryptStored(repo, "conn-1", "tenant-1")).toBe(CRED_A);
    expect(repo.audits.length).toBe(auditsBefore);
  });

  it("same key + same credential = replayed:true, nothing re-stored", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    const s = svc(repo);
    await s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0002",
    });
    const ctBefore = repo.tokens.get("conn-1")!.ciphertext;
    const replay = await s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0002",
    });
    expect(replay.replayed).toBe(true);
    expect(repo.tokens.get("conn-1")!.ciphertext).toBe(ctBefore);
    expect(repo.audits).toHaveLength(1);
  });

  it("same key + same credential + different tokenExpiresAt = 409", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    const s = svc(repo);
    await s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0003",
      tokenExpiresAt: "2027-01-01T00:00:00.000Z",
    });
    await expect(s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0003",
      tokenExpiresAt: "2027-06-01T00:00:00.000Z",
    })).rejects.toMatchObject({ httpStatus: 409, reason: "IDEMPOTENCY_KEY" });
  });

  it("audit carries a keyed fingerprint only: no raw credential, no plain hash", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    repo.seed("conn-2", "tenant-1");
    const s = svc(repo);
    await s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0004",
    });
    // Same credential, different slot + key: fingerprint is context-bound.
    await s.storeCredential(SA, "conn-2", {
      credential: CRED_A, idempotencyKey: "cred-key-0005",
    });
    const dump = JSON.stringify(repo.audits);
    expect(dump).not.toContain(CRED_A);
    const plain = createHash("sha256").update(CRED_A).digest("hex");
    expect(dump).not.toContain(plain);
    const fps = repo.audits.map(
      (a) => (a.detail as { idemFingerprint?: unknown }).idemFingerprint,
    );
    for (const fp of fps) expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fps[0]).not.toBe(fps[1]);
  });

  it("no idempotencyKey: rotation still works, no fingerprint audited", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    const s = svc(repo);
    await s.storeCredential(SA, "conn-1", { credential: CRED_A });
    const rotated = await s.storeCredential(SA, "conn-1", { credential: CRED_B });
    expect(rotated.replayed).toBe(false);
    expect(decryptStored(repo, "conn-1", "tenant-1")).toBe(CRED_B);
    expect(JSON.stringify(repo.audits)).not.toContain("idemFingerprint");
  });

  it("legacy prior audit without fingerprint fails closed (409, use a new key)", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    // Pre-R33 audit row: eventId + target only, no fingerprint to verify.
    repo.audits.push({
      action: "CONNECTION_CREDENTIAL_STORED",
      eventId: "connection-credential:legacy-key-01",
      targetId: "conn-1",
      detail: { type: "META", credentialStored: true, providerVerified: false },
    });
    await expect(svc(repo).storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "legacy-key-01",
    })).rejects.toMatchObject({ httpStatus: 409, reason: "IDEMPOTENCY_KEY" });
    expect(repo.tokens.size).toBe(0);
  });

  it("vault key rotation: replay verifies under previous key, mismatch still 409", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    await svc(repo).storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0006",
    });
    const rotated = svc(repo, {
      TOKEN_ENCRYPTION_KEY: KEY2, TOKEN_ENCRYPTION_KEY_PREVIOUS: KEY1,
    });
    const replay = await rotated.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0006",
    });
    expect(replay.replayed).toBe(true);
    await expect(rotated.storeCredential(SA, "conn-1", {
      credential: CRED_B, idempotencyKey: "cred-key-0006",
    })).rejects.toMatchObject({ httpStatus: 409, reason: "IDEMPOTENCY_KEY" });
    // Previous key dropped entirely: cannot verify -> fail closed 409.
    await expect(svc(repo, { TOKEN_ENCRYPTION_KEY: KEY2 }).storeCredential(
      SA, "conn-1", { credential: CRED_A, idempotencyKey: "cred-key-0006" },
    )).rejects.toMatchObject({ httpStatus: 409, reason: "IDEMPOTENCY_KEY" });
  });

  it("same key on a different slot still 409 (regression)", async () => {
    const repo = new FakeRepo();
    repo.seed("conn-1", "tenant-1");
    repo.seed("conn-2", "tenant-2");
    const s = svc(repo);
    await s.storeCredential(SA, "conn-1", {
      credential: CRED_A, idempotencyKey: "cred-key-0007",
    });
    await expect(s.storeCredential(SA, "conn-2", {
      credential: CRED_A, idempotencyKey: "cred-key-0007",
    })).rejects.toMatchObject({ httpStatus: 409, reason: "IDEMPOTENCY_KEY" });
  });
});

describe("R33-B S2: upsertToken update pinned by (connectionId, tenantId)", () => {
  it("plan: no row = create, same tenant = update, mismatch fails", () => {
    expect(planTokenUpsert(undefined, "tenant-1")).toBe("create");
    expect(planTokenUpsert(undefined, null)).toBe("create");
    expect(planTokenUpsert("tenant-1", "tenant-1")).toBe("update");
    expect(planTokenUpsert(null, null)).toBe("update");
    for (const [existing, incoming] of [
      ["tenant-1", "tenant-2"], ["tenant-1", null], [null, "tenant-1"],
    ] as const) {
      let thrown: unknown;
      try { planTokenUpsert(existing, incoming); } catch (e) { thrown = e; }
      expect(thrown).toMatchObject({
        httpStatus: 409, reason: "CONNECTION_TOKEN_TENANT_MISMATCH",
      });
    }
  });

  it("Prisma repo: no unpinned upsert, update never rewrites tenantId", () => {
    const src = readFileSync(
      join(__dirname, "../src/connections/connections-repository.ts"), "utf8",
    );
    const block = src.slice(src.indexOf("upsertToken: async"), src.indexOf("deleteToken:"));
    expect(block).not.toContain("encryptedToken.upsert");
    expect(block).toContain("encryptedToken.updateMany");
    expect(block).toContain("where: { connectionId, tenantId }");
    // Create stamps the slot tenant; the pinned update must not rewrite it.
    const update = block.slice(block.indexOf("encryptedToken.updateMany"));
    expect(update).not.toMatch(/data:\s*\{[^}]*tenantId/);
  });
});
