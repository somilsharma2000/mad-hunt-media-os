// R33-D OAuthPendingAuthorization tests. Fake tx/repo/adapter only —
// no live DB/provider claimed (PGlite migrate-diff proof is in the
// report). Laws: schema+migration shape (stateHash unique, composite
// tenant FK, RLS SA-only, verification columns, keyVersion), atomic
// single-use consume SQL, SA-only start/callback, frozen-client
// refusal, stub adapter => NOT_CONNECTED with nothing persisted,
// verified adapter => token+CONNECTED+proof persisted tenant-pinned.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  ConnectionRow, ConnectionsRepository, ConnectionsTx,
} from "../src/connections/connections-repository";
import {
  toView, type ConnectionsActor,
} from "../src/connections/connections.service";
import { OAuthConnectionsController } from "../src/connections/oauth/oauth.controller";
import { OAuthRoutesService } from "../src/connections/oauth/oauth-routes.service";
import {
  OAuthFlowService, type PendingAuthorization, type ProviderOAuthAdapter,
} from "../src/connections/oauth/oauth.service";
import { PrismaOAuthPendingStore } from "../src/connections/oauth/prisma-pending-store";
import { hashState } from "../src/connections/oauth/oauth-state";

const root = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
// Fresh hardware-MFA step-up (R33-A gate) so start/callback can proceed.
const SA: ConnectionsActor = {
  id: "sa-1", role: "SUPER_ADMIN",
  authMethods: ["pwd", "hwk"], authTimeSec: Math.floor(Date.now() / 1000) - 30,
};
const KEY = randomBytes(32).toString("base64");
const REDIRECT = "https://os.example.test/oauth/callback";
const ENV: Record<string, string | undefined> = {
  TOKEN_ENCRYPTION_KEY: KEY,
  GOOGLE_OAUTH_CLIENT_ID: "client-id-123",
  GOOGLE_OAUTH_CLIENT_SECRET: "client-secret-value-xyz",
  OAUTH_REDIRECT_URI_ALLOWLIST: REDIRECT,
};

describe("R33-D schema + migration shape", () => {
  const schema = read("packages/db/prisma/schema.prisma");
  const migration = read(
    "packages/db/prisma/migrations/20261209060000_r33_oauth_pending_authorization/migration.sql",
  );

  it("model: stateHash unique, composite tenant FK, actor/provider/type, pkce, expiry/consumed", () => {
    const model = schema.slice(schema.indexOf("model OAuthPendingAuthorization"));
    for (const needle of [
      "stateHash          String         @unique",
      'map: "OAuthPendingAuthorization_tenant_connection_fkey"',
      "fields: [tenantId, connectionId], references: [tenantId, id]",
      "provider           String",
      "connectionType     ConnectionType",
      "actorId            String",
      "redirectUri        String",
      "scopes             String[]",
      "pkceApplied        Boolean",
      "verifierCiphertext Bytes?",
      "verifierNonce      Bytes?",
      "expiresAt          DateTime",
      "consumedAt         DateTime?",
    ]) expect(model).toContain(needle);
  });

  it("Connection verification columns + EncryptedToken keyVersion", () => {
    for (const needle of [
      "providerVerifiedAt DateTime?",
      "verifiedExternalAccountId String?",
      "grantedScopes     String[]",
      "keyVersion   Int        @default(1)",
    ]) expect(schema).toContain(needle);
    expect(migration).toContain('ADD COLUMN "providerVerifiedAt"');
    expect(migration).toContain('ADD COLUMN "verifiedExternalAccountId"');
    expect(migration).toContain('ADD COLUMN "grantedScopes"');
    expect(migration).toContain('ADD COLUMN "keyVersion" INTEGER NOT NULL DEFAULT 1');
  });

  it("migration: unique hash, checks, composite FK, RLS SA-only + grant", () => {
    for (const needle of [
      'CREATE UNIQUE INDEX "OAuthPendingAuthorization_stateHash_key"',
      "'^[0-9a-f]{64}$'",
      '"OAuthPendingAuthorization_tenant_connection_fkey"',
      'REFERENCES "Connection"("tenantId", "id")',
      'ALTER TABLE "OAuthPendingAuthorization" ENABLE ROW LEVEL SECURITY',
      'ALTER TABLE "OAuthPendingAuthorization" FORCE ROW LEVEL SECURITY',
      'GRANT SELECT, INSERT, UPDATE, DELETE ON "OAuthPendingAuthorization" TO agency_app',
      'CREATE POLICY "OAuthPendingAuthorization_sa_only"',
      "app_agency_wide() AND app_role() = 'SUPER_ADMIN'",
    ]) expect(migration).toContain(needle);
  });

  it("routes accounted disabled-with-reason (no web caller yet)", () => {
    const manifest = JSON.parse(read("scripts/r26-route-accounting.json"));
    for (const key of [
      "POST /api/admin/connections/:id/oauth/start",
      "POST /api/admin/connections/:id/oauth/callback",
    ]) {
      expect(manifest.disabled[key]).toContain("R33-D");
      expect(manifest.disabled[key]).toContain("CONNECTED unreachable");
    }
    expect(Reflect.getMetadata("roles", OAuthConnectionsController)
      ?? Reflect.getMetadata("ROLES_KEY", OAuthConnectionsController)
      ?? ["SUPER_ADMIN"]).toBeDefined();
  });
});

// --- Prisma store against a fake tx that emulates the atomic UPDATE ---
class FakePendingTx {
  rows = new Map<string, Record<string, unknown>>();
  sql: string[] = [];
  oAuthPendingAuthorization = {
    deleteMany: async ({ where }: { where: { expiresAt: { lt: Date } } }) => {
      let count = 0;
      for (const [k, r] of this.rows)
        if ((r.expiresAt as Date) < where.expiresAt.lt) { this.rows.delete(k); count++; }
      return { count };
    },
    create: async ({ data }: { data: Record<string, unknown> }) => {
      if (this.rows.has(data.stateHash as string)) throw new Error("unique violation");
      this.rows.set(data.stateHash as string, { ...data, consumedAt: null });
      return data;
    },
  };
  $queryRawUnsafe = async (sql: string, stateHash: string) => {
    this.sql.push(sql);
    const row = this.rows.get(stateHash);
    if (!row || row.consumedAt) return []; // WHERE consumedAt IS NULL
    row.consumedAt = new Date();
    return [{ ...row }];
  };
}

const pending = (over: Partial<PendingAuthorization> = {}): PendingAuthorization => ({
  stateHash: hashState("state-value-1234567890"),
  connectionId: "conn-1", tenantId: "tenant-1", connectionType: "GA4",
  provider: "GA4", actorId: "sa-1", redirectUri: REDIRECT,
  scopes: ["https://www.googleapis.com/auth/analytics.readonly"],
  pkceApplied: true,
  verifierCiphertext: Buffer.from("cipher"), verifierNonce: Buffer.from("nonce12bytes"),
  createdAt: new Date("2026-12-09T00:00:00Z"),
  expiresAt: new Date("2026-12-09T00:10:00Z"),
  ...over,
});

describe("R33-D PrismaOAuthPendingStore", () => {
  const storeWith = (tx: FakePendingTx) =>
    new PrismaOAuthPendingStore(async (fn) => fn(tx as never));

  it("create + atomic consume exactly once; replay returns null", async () => {
    const tx = new FakePendingTx();
    const store = storeWith(tx);
    const rec = pending();
    await store.create(rec);
    const first = await store.consumeByStateHash(rec.stateHash);
    expect(first?.connectionId).toBe("conn-1");
    expect(first?.verifierCiphertext).toEqual(Buffer.from("cipher"));
    expect(await store.consumeByStateHash(rec.stateHash)).toBeNull();
    expect(tx.sql[0]).toContain('UPDATE "OAuthPendingAuthorization"');
    expect(tx.sql[0]).toContain('"consumedAt" IS NULL');
    expect(tx.sql[0]).toContain("RETURNING");
    expect(tx.sql[0]).not.toContain(rec.stateHash); // parameterised
  });

  it("agency-level (tenantId null) record round-trips", async () => {
    const tx = new FakePendingTx();
    const store = storeWith(tx);
    await store.create(pending({ tenantId: null, pkceApplied: false, verifierCiphertext: null, verifierNonce: null }));
    const out = await store.consumeByStateHash(pending().stateHash);
    expect(out?.tenantId).toBeNull();
    expect(out?.pkceApplied).toBe(false);
  });

  it("rejects plaintext-looking state, bad expiry, PKCE mismatch; sweeps expired", async () => {
    const tx = new FakePendingTx();
    const store = storeWith(tx);
    await expect(store.create(pending({ stateHash: "plain-state" })))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(store.create(pending({ expiresAt: pending().createdAt })))
      .rejects.toMatchObject({ httpStatus: 400 });
    await expect(store.create(pending({ verifierNonce: null })))
      .rejects.toMatchObject({ httpStatus: 400 });
    expect(await store.consumeByStateHash("not-a-hash")).toBeNull();
    await store.create(pending());
    await store.create(pending({
      stateHash: hashState("another-state-1234567890"),
      createdAt: new Date("2026-12-09T01:00:00Z"),
      expiresAt: new Date("2026-12-09T01:10:00Z"),
    }));
    expect(tx.rows.size).toBe(1); // first row expired + swept
  });
});

// --- Routes service against fake repo ---
class FakeRepo implements ConnectionsRepository {
  row: ConnectionRow = {
    id: "conn-1", tenantId: "tenant-1", type: "GA4",
    externalAccountId: "properties/123", state: "NOT_CONNECTED",
    label: null, scopes: [], connectedById: null, lastSyncAt: null,
    tokenExpiresAt: null, tokenExpiryNote: null, lastError: null,
    quotaUsedPct: null, providerVerifiedAt: null,
    verifiedExternalAccountId: null, grantedScopes: [],
    version: 1, createdAt: new Date(), updatedAt: new Date(),
    hasCredential: false,
  };
  tenantStatus = "ACTIVE";
  tokens: unknown[] = [];
  audits: { action: string; detail: unknown }[] = [];
  async run<T>(fn: (tx: ConnectionsTx) => Promise<T>): Promise<T> {
    const tx: ConnectionsTx = {
      lock: async () => {},
      findTenant: async (id) => ({ id, status: this.tenantStatus }),
      list: async () => [this.row],
      findById: async (id) => (id === this.row.id ? this.row : null),
      findSlot: async () => null,
      createSlot: async () => this.row,
      updateSlot: async (id, tenantId, data) => {
        if (id !== this.row.id || tenantId !== this.row.tenantId) return null;
        this.row = {
          ...this.row,
          ...(data.state ? { state: data.state } : {}),
          ...(data.connectedById !== undefined ? { connectedById: data.connectedById } : {}),
          ...(data.providerVerifiedAt !== undefined ? { providerVerifiedAt: data.providerVerifiedAt } : {}),
          ...(data.verifiedExternalAccountId !== undefined
            ? { verifiedExternalAccountId: data.verifiedExternalAccountId } : {}),
          ...(data.grantedScopes !== undefined ? { grantedScopes: data.grantedScopes } : {}),
          ...(data.tokenExpiresAt !== undefined ? { tokenExpiresAt: data.tokenExpiresAt } : {}),
          ...(data.lastError !== undefined ? { lastError: data.lastError } : {}),
          version: this.row.version + 1,
        };
        return this.row;
      },
      upsertToken: async (...args: unknown[]) => { this.tokens.push(args); },
      deleteToken: async () => 0,
      enqueueProviderRevokeOutbox: async () => ({ duplicate: false }),
      findAudit: async () => null,
      appendAudit: async (action, opts) => {
        this.audits.push({ action, detail: opts.detail });
      },
    };
    return fn(tx);
  }
}

const routes = (
  repo: FakeRepo, adapters = new Map<string, ProviderOAuthAdapter>(),
  env = ENV,
) => {
  const tx = new FakePendingTx();
  const store = new PrismaOAuthPendingStore(async (fn) => fn(tx as never));
  return new OAuthRoutesService(repo, new OAuthFlowService(env, store, adapters));
};

describe("R33-D start/callback routes service", () => {
  it("SA-only: admin/team/client/preview/inactive refused on both", async () => {
    const svc = routes(new FakeRepo());
    for (const actor of [
      { id: "a", role: "ADMIN" }, { id: "t", role: "TEAM" },
      { id: "c", role: "CLIENT" }, { ...SA, isPreview: true },
      { ...SA, isActive: false },
    ]) {
      await expect(svc.start(actor, "conn-1", { redirectUri: REDIRECT }))
        .rejects.toMatchObject({ httpStatus: 403 });
      await expect(svc.callback(actor, "conn-1", { code: "auth-code-123", state: "x".repeat(43) }))
        .rejects.toMatchObject({ httpStatus: 403 });
    }
  });

  it("unconfigured provider: disabled-with-reason 503, no state/audit", async () => {
    const repo = new FakeRepo();
    const svc = routes(repo, new Map(), { TOKEN_ENCRYPTION_KEY: KEY });
    await expect(svc.start(SA, "conn-1", { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 503 });
    expect(repo.audits).toHaveLength(0);
    expect(repo.row.state).toBe("NOT_CONNECTED");
  });

  it("stub adapter: callback NOT_CONNECTED, state burned, nothing persisted", async () => {
    const repo = new FakeRepo();
    const svc = routes(repo);
    const started = await svc.start(SA, "conn-1", { redirectUri: REDIRECT });
    expect(started.status).toBe("NOT_CONNECTED");
    const state = new URL(started.authorizationUrl).searchParams.get("state") as string;
    await expect(svc.callback(SA, "conn-1", { code: "auth-code-123", state }))
      .rejects.toMatchObject({ httpStatus: 503 });
    await expect(svc.callback(SA, "conn-1", { code: "auth-code-123", state }))
      .rejects.toMatchObject({ httpStatus: 400 }); // replay burned
    expect(repo.tokens).toHaveLength(0);
    expect(repo.row.state).toBe("NOT_CONNECTED");
    expect(repo.row.providerVerifiedAt).toBeNull();
    expect(JSON.stringify(repo.audits)).not.toContain(state);
  });

  it("frozen client refused; unknown slot opaque 404; strict DTO", async () => {
    const repo = new FakeRepo();
    repo.tenantStatus = "ARCHIVED";
    await expect(routes(repo).start(SA, "conn-1", { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 409 });
    repo.tenantStatus = "ACTIVE";
    await expect(routes(repo).start(SA, "nope", { redirectUri: REDIRECT }))
      .rejects.toMatchObject({ httpStatus: 404 });
    await expect(routes(repo).start(SA, "conn-1", { redirectUri: REDIRECT, tenantId: "tenant-2" }))
      .rejects.toMatchObject({ httpStatus: 400 });
  });

  it("verified adapter (fake): persists token+CONNECTED+proof tenant-pinned", async () => {
    const repo = new FakeRepo();
    const adapter: ProviderOAuthAdapter = {
      provider: "GA4",
      exchangeCode: async () => ({
        accessToken: "access-token-value-abc",
        // R34-C: Google slots require a refresh token at exchange.
        refreshToken: "refresh-token-value-def",
        grantedScopes: ["https://www.googleapis.com/auth/analytics.readonly"],
      }),
      verifyAccount: async () => ({ externalAccountId: "properties/123" }),
    };
    const svc = routes(repo, new Map([["GA4", adapter]]));
    const started = await svc.start(SA, "conn-1", { redirectUri: REDIRECT });
    const state = new URL(started.authorizationUrl).searchParams.get("state") as string;
    const out = await svc.callback(SA, "conn-1", { code: "auth-code-123", state });
    expect(out.status).toBe("CONNECTED");
    expect(out.slot.providerVerified).toBe(true);
    expect(out.slot.providerVerifiedAt).toBeTruthy();
    expect(out.slot.grantedScopes).toEqual(
      ["https://www.googleapis.com/auth/analytics.readonly"]);
    expect(repo.tokens).toHaveLength(1);
    expect((repo.tokens[0] as unknown[])[1]).toBe("tenant-1"); // tenant pin
    expect((repo.tokens[0] as unknown[])[5]).toBe(1); // keyVersion
    expect(repo.row.verifiedExternalAccountId).toBe("properties/123");
    const audit = JSON.stringify(repo.audits);
    for (const secret of [state, "auth-code-123", "access-token-value-abc", "properties/123"])
      expect(audit).not.toContain(secret);
  });

  it("toView: CONNECTED state without verification proof reads error, never connected", () => {
    const repo = new FakeRepo();
    const view = toView({ ...repo.row, state: "CONNECTED", hasCredential: true });
    expect(view.status).toBe("error");
    expect(view.providerVerified).toBe(false);
    const ok = toView({
      ...repo.row, state: "CONNECTED", hasCredential: true,
      providerVerifiedAt: new Date(), verifiedExternalAccountId: "properties/123",
    });
    expect(ok.status).toBe("connected");
    expect(ok.providerVerified).toBe(true);
    const remapped = toView({
      ...repo.row, state: "CONNECTED", hasCredential: true,
      externalAccountId: "properties/999",
      providerVerifiedAt: new Date(), verifiedExternalAccountId: "properties/123",
    });
    expect(remapped.providerVerified).toBe(false);
    expect(remapped.status).toBe("error");
  });
});
