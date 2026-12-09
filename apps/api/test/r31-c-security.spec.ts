// R31-C security: RevokedSession writer fail-closed hardening.
// Local test issuer + fake Prisma delegates only. NO live Keycloak/DB.
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { prisma } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";
import { RevocationService } from "../src/auth/revocation.service";
import { KeycloakGuard } from "../src/auth/keycloak.guard";

const ISSUER = "http://localhost:8080/realms/agency-os";
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let jwks: ReturnType<typeof createLocalJWKSet>;
const nowSec = () => Math.floor(Date.now() / 1000);

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const pub = { ...(await exportJWK(pair.publicKey)), kid: "r31-key", alg: "RS256", use: "sig" };
  jwks = createLocalJWKSet({ keys: [pub as never] });
  process.env.KEYCLOAK_URL = "http://localhost:8080";
  process.env.KEYCLOAK_REALM = "agency-os";
  process.env.KEYCLOAK_AUDIENCE = "agency-os-api";
});

function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, fakes);
}
const svc = () => new RevocationService({ log: async () => undefined } as never);
const logoutToken = (claims: Record<string, unknown>, iat = nowSec()) =>
  new SignJWT({ events: { "http://schemas.openid.net/event/backchannel-logout": {} }, ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "r31-key" })
    .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("kc-team-1")
    .setIssuedAt(iat).sign(privateKey);

describe("R31-C back-channel logout writer", () => {
  it("writes RevokedSession + audit; replay is idempotent (one audit row)", async () => {
    const rows: Record<string, unknown>[] = [];
    const audits: Record<string, unknown>[] = [];
    install({
      user: { findUnique: async () => ({ id: "team-1", keycloakId: "kc-team-1", role: "TEAM" }) },
      revokedSession: {
        upsert: async (a: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
          const existing = rows.find((r) => r.sessionId === a.create.sessionId);
          if (existing) Object.assign(existing, a.update); else rows.push({ ...a.create });
          return existing ?? rows[rows.length - 1];
        },
      },
      auditLog: {
        create: async (a: { data: Record<string, unknown> }) => { audits.push(a.data); return a.data; },
        findMany: async () => audits,
        findFirst: async (a: { where: { eventId?: string } }) =>
          audits.find((x) => x.eventId === a.where.eventId) ?? null,
      },
    });
    const token = await logoutToken({ sid: "sid-9", jti: "jti-9" });
    await expect(svc().handleBackchannelLogout(token, jwks)).resolves.toEqual({ revoked: true });
    await expect(svc().handleBackchannelLogout(token, jwks)).resolves.toEqual({ revoked: true });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: "team-1", sessionId: "sid-9" });
    expect(audits).toHaveLength(1);
  });

  it("sub-only watermark never moves backwards from a stale snapshot", async () => {
    const newer = new Date(Date.now() + 60_000);
    let updates = 0;
    install({
      user: {
        findUnique: async (a: { where: Record<string, unknown> }) =>
          a.where.keycloakId
            ? { id: "team-1", keycloakId: "kc-team-1", role: "TEAM", sessionsRevokedBefore: null }
            : { sessionsRevokedBefore: newer },
        update: async () => { updates += 1; return {}; },
      },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null },
    });
    await expect(svc().handleBackchannelLogout(await logoutToken({}), jwks))
      .resolves.toEqual({ revoked: true });
    expect(updates).toBe(0);
  });

  it("P2002 without revocation in force => 503, never false success", async () => {
    install({
      user: { findUnique: async () => ({ id: "team-1", keycloakId: "kc-team-1", role: "TEAM" }) },
      revokedSession: {
        upsert: async () => { throw Object.assign(new Error("unique"), { code: "P2002" }); },
        findFirst: async () => null,
      },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null },
    });
    await expect(svc().handleBackchannelLogout(await logoutToken({ sid: "sid-x" }), jwks))
      .rejects.toThrow(/could not be recorded/);
  });

  it("P2002 with revocation already in force => success (concurrent duplicate)", async () => {
    install({
      user: { findUnique: async () => ({ id: "team-1", keycloakId: "kc-team-1", role: "TEAM" }) },
      revokedSession: {
        upsert: async () => ({}),
        findFirst: async () => ({ id: "r1" }),
      },
      auditLog: {
        create: async () => { throw Object.assign(new Error("unique eventId"), { code: "P2002" }); },
        findMany: async () => [], findFirst: async () => null,
      },
    });
    await expect(svc().handleBackchannelLogout(await logoutToken({ sid: "sid-y" }), jwks))
      .resolves.toEqual({ revoked: true });
  });

  it("missing audit delegate fails closed (no silent unaudited revocation)", async () => {
    install({
      user: { findUnique: async () => ({ id: "team-1", keycloakId: "kc-team-1", role: "TEAM" }) },
      revokedSession: { upsert: async () => ({}) },
      // no auditLog delegate at all
    });
    await expect(svc().handleBackchannelLogout(await logoutToken({ sid: "sid-z" }), jwks))
      .rejects.toThrow();
  });
});

describe("R31-C revokeSession input + guard expiry", () => {
  const saCtx = {
    userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
    accessibleTenantIds: null, isActive: true, grants: [], authMethods: [],
  } as unknown as TenantContext;

  it("trims sessionId so the row matches the token sid verbatim; bounds length", async () => {
    let upserted: { create: { sessionId: string } } | undefined;
    install({
      user: { findUnique: async () => ({ id: "team-1" }) },
      revokedSession: { upsert: async (a: never) => { upserted = a; return a; } },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null },
    });
    await tenantContextStorage.run(saCtx, () =>
      svc().revokeSession({ userId: "team-1", sessionId: "  sid-1  ", reason: " lost " }));
    expect(upserted?.create.sessionId).toBe("sid-1");
    await expect(tenantContextStorage.run(saCtx, () =>
      svc().revokeSession({ userId: "team-1", sessionId: "x".repeat(513), reason: "r" })))
      .rejects.toThrow(/session id/);
  });

  it("guard revocation query honours expiresAt (temporary revocation lifts)", async () => {
    let where: Record<string, unknown> | undefined;
    install({
      revokedSession: {
        findFirst: async (a: { where: Record<string, unknown> }) => { where = a.where; return null; },
      },
    });
    const guard = new KeycloakGuard({ getAllAndOverride: () => undefined } as never);
    const assertNotRevoked = (guard as unknown as {
      assertNotRevoked: (i: unknown, u: unknown) => Promise<void>;
    }).assertNotRevoked.bind(guard);
    await assertNotRevoked(
      { sessionId: "sid-1", jwtId: null, issuedAtSec: nowSec() },
      { id: "team-1", role: "TEAM", sessionsRevokedBefore: null },
    );
    expect(where).toMatchObject({ userId: "team-1", sessionId: { in: ["sid-1"] } });
    expect(JSON.stringify(where)).toContain("expiresAt");
  });
});
