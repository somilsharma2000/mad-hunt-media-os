// Run16 Worker C — auth/Keycloak/grants/break-glass tests.
// Local test issuer ONLY (jose keypair + local JWKS + a localhost JWKS
// HTTP server for the guard). NO live Keycloak, NO real credentials,
// NO database: fake Prisma delegates, same pattern as run13-controls.
import { createServer, type Server } from "node:http";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { prisma } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage } from "../src/tenancy/tenant-context";
import type { TenantContext } from "../src/tenancy/tenant-context";
import {
  oidcConfigFromEnv, verifyAccessToken, verifyLogoutToken, hasFreshHardwareMfa,
  type OidcConfig,
} from "../src/auth/oidc";
import { assertIdentityShape, resolveAccessibleScope } from "../src/auth/identity";
import { decide, actorFromContext, validateBreakGlassApproval } from "../src/auth/policy";
import { KeycloakGuard } from "../src/auth/keycloak.guard";
import { ROLES_KEY, PUBLIC_KEY } from "../src/auth/roles.decorator";
import { BreakGlassService } from "../src/auth/break-glass.service";
import { PowerGrantsService } from "../src/auth/grants.service";
import { OffboardingService } from "../src/auth/offboarding.service";
import { RevocationService } from "../src/auth/revocation.service";

const ISSUER = "http://localhost:8080/realms/agency-os";
const CONFIG: OidcConfig = {
  issuer: ISSUER, audience: "agency-os-api", algorithms: ["RS256"],
  maxTokenLifetimeSec: 3600, clockToleranceSec: 5,
};
let privateKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let jwks: ReturnType<typeof createLocalJWKSet>;
let publicJwk: Record<string, unknown>;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  publicJwk = { ...(await exportJWK(pair.publicKey)), kid: "test-key-1", alg: "RS256", use: "sig" };
  jwks = createLocalJWKSet({ keys: [publicJwk as never] });
});

const nowSec = () => Math.floor(Date.now() / 1000);

async function sign(claims: Record<string, unknown>, opts: { typ?: string; expInSec?: number; iatSec?: number } = {}): Promise<string> {
  const iat = opts.iatSec ?? nowSec();
  return new SignJWT({ typ: opts.typ ?? "Bearer", sid: "sid-1", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
    .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("kc-team-1")
    .setIssuedAt(iat).setExpirationTime(iat + (opts.expInSec ?? 300))
    .sign(privateKey);
}

// --- fake DB ---------------------------------------------------------------
function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, fakes);
}
const ctx = (over: Partial<TenantContext> & { authTimeSec?: number }): TenantContext => ({
  userId: "sa-1", keycloakId: "k-sa", role: "SUPER_ADMIN", tenantId: null,
  accessibleTenantIds: null, isActive: true, grants: [],
  authMethods: ["hwk"], authTimeSec: nowSec(), ...over,
} as TenantContext);
const as = <T>(c: TenantContext, fn: () => Promise<T>): Promise<T> => tenantContextStorage.run(c, fn);

describe("OIDC access-token validation (local test issuer)", () => {
  it("accepts a Keycloak-shaped access token and extracts amr/auth_time", async () => {
    const token = await sign({ amr: ["pwd", "hwk"], acr: "1", auth_time: nowSec() - 60, azp: "agency-os-web" });
    const id = await verifyAccessToken(token, CONFIG, jwks);
    expect(id.subject).toBe("kc-team-1");
    expect(id.authMethods).toEqual(["pwd", "hwk"]);
    expect(id.acr).toBe("1");
    expect(hasFreshHardwareMfa(id.authMethods, id.authTimeSec)).toBe(true);
  });
  it("rejects ID tokens, missing typ, expired, wrong audience/issuer shape", async () => {
    await expect(verifyAccessToken(await sign({}, { typ: "ID" }), CONFIG, jwks)).rejects.toThrow(/access token/);
    const noTyp = await new SignJWT({ sid: "s" }).setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("x")
      .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300).sign(privateKey);
    await expect(verifyAccessToken(noTyp, CONFIG, jwks)).rejects.toThrow(/access token/);
    await expect(verifyAccessToken(await sign({}, { iatSec: nowSec() - 600, expInSec: 300 }), CONFIG, jwks))
      .rejects.toThrow(/Invalid or expired/);
    await expect(verifyAccessToken(await sign({}), { ...CONFIG, audience: "other-api" }, jwks))
      .rejects.toThrow(/Invalid or expired/);
    await expect(verifyAccessToken(await sign({}), { ...CONFIG, issuer: ISSUER + "-evil" }, jwks))
      .rejects.toThrow(/Invalid or expired/);
  });
  it("rejects no-exp, no-session, over-long lifetime, future iat, malformed amr", async () => {
    const noExp = await new SignJWT({ typ: "Bearer", sid: "s" }).setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("x").setIssuedAt(nowSec()).sign(privateKey);
    await expect(verifyAccessToken(noExp, CONFIG, jwks)).rejects.toThrow(/Invalid or expired/);
    const noSid = await new SignJWT({ typ: "Bearer" }).setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("x")
      .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300).sign(privateKey);
    await expect(verifyAccessToken(noSid, CONFIG, jwks)).rejects.toThrow(/no session id/);
    await expect(verifyAccessToken(await sign({}, { expInSec: 7200 }), CONFIG, jwks)).rejects.toThrow(/lifetime exceeds/);
    await expect(verifyAccessToken(await sign({}, { iatSec: nowSec() + 3600 }), CONFIG, jwks)).rejects.toThrow();
    await expect(verifyAccessToken(await sign({ amr: "hwk" }), CONFIG, jwks)).rejects.toThrow(/amr/);
  });
  it("rejects alg confusion (HS256/none) and tampered tokens", async () => {
    const hs = await new SignJWT({ typ: "Bearer", sid: "s" }).setProtectedHeader({ alg: "HS256" })
      .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("x")
      .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300)
      .sign(new TextEncoder().encode("secret-secret-secret-secret-1234"));
    await expect(verifyAccessToken(hs, CONFIG, jwks)).rejects.toThrow(/Invalid or expired/);
    const good = await sign({});
    const tampered = good.slice(0, -4) + "AAAA";
    await expect(verifyAccessToken(tampered, CONFIG, jwks)).rejects.toThrow(/Invalid or expired/);
  });
  it("config parsing fails closed", () => {
    expect(() => oidcConfigFromEnv({} as NodeJS.ProcessEnv)).toThrow(/not configured/);
    expect(() => oidcConfigFromEnv({ KEYCLOAK_URL: "http://x", KEYCLOAK_REALM: "r", KEYCLOAK_JWT_ALGS: "none,HS256" } as NodeJS.ProcessEnv))
      .toThrow(/no valid JWT algorithm/);
    expect(() => oidcConfigFromEnv({ NODE_ENV: "production", KEYCLOAK_URL: "http://x", KEYCLOAK_REALM: "r" } as NodeJS.ProcessEnv))
      .toThrow(/AUDIENCE/);
    const cfg = oidcConfigFromEnv({ KEYCLOAK_URL: "https://kc.example/", KEYCLOAK_REALM: "agency-os", KEYCLOAK_AUDIENCE: "agency-os-api" } as NodeJS.ProcessEnv);
    expect(cfg.issuer).toBe("https://kc.example/realms/agency-os");
  });
  it("hwk freshness: stale or missing auth_time fails", () => {
    expect(hasFreshHardwareMfa(["hwk"], nowSec() - 3600)).toBe(false);
    expect(hasFreshHardwareMfa(["hwk"], null)).toBe(false);
    expect(hasFreshHardwareMfa(["otp"], nowSec())).toBe(false);
    expect(hasFreshHardwareMfa(undefined, nowSec())).toBe(false);
  });
});

describe("identity mapping + scope (grant never widens)", () => {
  it("AM assigned A + live grant on B => scope [A] only, policy denies B", () => {
    const scope = resolveAccessibleScope(
      { id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null },
      [{ tenantId: "tenant-a" }],
      [{ userId: "am-1", module: "SEO", action: "EDIT", tenantId: "tenant-b", expiresAt: null, revokedAt: null }],
    );
    expect(scope.accessibleTenantIds).toEqual(["tenant-a"]);
    const actor = {
      userId: "am-1", role: "ACCOUNT_MANAGER" as const, tenantId: null,
      accessibleTenantIds: scope.accessibleTenantIds, isActive: true, grants: scope.grants,
    };
    expect(decide(actor, { module: "SEO", action: "EDIT", tenantId: "tenant-b" }).allow).toBe(false);
  });
  it("corrupt identity shapes denied", () => {
    expect(() => assertIdentityShape({ role: "WIZARD", tenantId: null })).toThrow(/Unknown role/);
    expect(() => assertIdentityShape({ role: "TEAM", tenantId: "t" })).toThrow(/must not carry a tenant/);
    expect(() => assertIdentityShape({ role: "CLIENT", tenantId: null })).toThrow(/no tenant/);
    expect(() => assertIdentityShape({ role: "ADMIN", tenantId: "t" })).toThrow(/must not carry a tenant/);
  });
  it("actorFromContext: undefined isActive is NOT active", () => {
    const c = ctx({ role: "TEAM", accessibleTenantIds: ["tenant-a"] });
    delete (c as Partial<TenantContext>).isActive;
    expect(actorFromContext(c).isActive).toBe(false);
  });
});

describe("KeycloakGuard against local JWKS server + fake DB", () => {
  let server: Server;
  let baseUrl: string;
  const users: Record<string, unknown> = {
    "kc-am-1": { id: "am-1", keycloakId: "kc-am-1", role: "ACCOUNT_MANAGER", tenantId: null, isActive: true, sessionsRevokedBefore: null },
  };
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url?.endsWith("/protocol/openid-connect/certs")) {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ keys: [publicJwk] }));
      } else { res.statusCode = 404; res.end(); }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });
  afterAll(async () => { await new Promise<void>((r) => server.close(() => r())); });

  function guardContext(token: string | null, roles: string[] | undefined) {
    const reflector = {
      getAllAndOverride: (key: string) => (key === PUBLIC_KEY ? false : key === ROLES_KEY ? roles : undefined),
    };
    const guard = new KeycloakGuard(reflector as never);
    const req: Record<string, unknown> = { headers: token ? { authorization: `Bearer ${token}` } : {} };
    const ec = {
      getHandler: () => ({}), getClass: () => ({}),
      switchToHttp: () => ({ getRequest: () => req }),
    };
    return { guard, ec: ec as never, req };
  }
  function installGuardDb(revoked = false) {
    install({
      user: { findUnique: async ({ where }: { where: { keycloakId: string } }) => users[where.keycloakId] ?? null },
      revokedSession: { findFirst: async () => (revoked ? { id: "r1" } : null) },
      clientAssignment: { findMany: async () => [{ tenantId: "tenant-a" }] },
      powerGrant: { findMany: async () => [{ userId: "am-1", module: "SEO", action: "EDIT", tenantId: "tenant-b", expiresAt: null, revokedAt: null }] },
    });
  }
  it("valid token => context with assigned scope only, amr + authTime captured", async () => {
    process.env.KEYCLOAK_URL = baseUrl; process.env.KEYCLOAK_REALM = "agency-os";
    process.env.KEYCLOAK_AUDIENCE = "agency-os-api";
    installGuardDb();
    const token = await new SignJWT({ typ: "Bearer", sid: "sid-9", amr: ["hwk"], auth_time: nowSec() })
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(`${baseUrl}/realms/agency-os`).setAudience("agency-os-api").setSubject("kc-am-1")
      .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300).sign(privateKey);
    const { guard, ec, req } = guardContext(token, ["ACCOUNT_MANAGER"]);
    await expect(guard.canActivate(ec)).resolves.toBe(true);
    const installed = req.tenantContext as TenantContext & { authTimeSec: number };
    expect(installed.userId).toBe("am-1");
    expect(installed.accessibleTenantIds).toEqual(["tenant-a"]); // grant on B did not widen
    expect(installed.authMethods).toEqual(["hwk"]);
    expect(installed.authTimeSec).toBeGreaterThan(0);
  });
  it("no token / wrong role / revoked session / unknown subject all deny", async () => {
    installGuardDb();
    const mk = async (sub: string) => new SignJWT({ typ: "Bearer", sid: "sid-9" })
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(`${baseUrl}/realms/agency-os`).setAudience("agency-os-api").setSubject(sub)
      .setIssuedAt(nowSec()).setExpirationTime(nowSec() + 300).sign(privateKey);
    let g = guardContext(null, ["ACCOUNT_MANAGER"]);
    await expect(g.guard.canActivate(g.ec)).rejects.toMatchObject({ status: 401 });
    g = guardContext(await mk("kc-am-1"), ["SUPER_ADMIN"]);
    await expect(g.guard.canActivate(g.ec)).rejects.toMatchObject({ status: 403 });
    g = guardContext(await mk("kc-am-1"), undefined);
    await expect(g.guard.canActivate(g.ec)).rejects.toMatchObject({ status: 403 });
    g = guardContext(await mk("kc-unknown"), ["ACCOUNT_MANAGER"]);
    await expect(g.guard.canActivate(g.ec)).rejects.toMatchObject({ status: 401 });
    installGuardDb(true);
    g = guardContext(await mk("kc-am-1"), ["ACCOUNT_MANAGER"]);
    await expect(g.guard.canActivate(g.ec)).rejects.toMatchObject({ status: 401 });
  });
});

describe("per-person grants service", () => {
  function installGrants() {
    const grants: Record<string, unknown>[] = [];
    const audits: Record<string, unknown>[] = [];
    install({
      user: { findUnique: async ({ where }: { where: { id: string } }) =>
        where.id === "team-1" ? { id: "team-1", role: "TEAM", isActive: true }
        : where.id === "client-1" ? { id: "client-1", role: "CLIENT", isActive: true } : null },
      tenant: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "tenant-a" ? { id: "tenant-a" } : null) },
      powerGrant: {
        findMany: async () => grants,
        create: async ({ data }: { data: Record<string, unknown> }) => { const g = { id: `g-${grants.length + 1}`, revokedAt: null, ...data }; grants.push(g); return g; },
        findUnique: async ({ where }: { where: { id: string } }) => grants.find((g) => g.id === where.id) ?? null,
        update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const g = grants.find((x) => x.id === where.id)!; Object.assign(g, data); return g;
        },
        updateMany: async () => ({ count: 0 }),
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; },
        findMany: async () => audits,
        findFirst: async ({ where }: { where: { eventId?: string } }) => audits.find((a) => a.eventId === where.eventId) ?? null,
      },
    });
    return { grants, audits };
  }
  it("grant + duplicate + invalid finance + unknown tenant + revoke idempotent", async () => {
    const { audits } = installGrants();
    const svc = new PowerGrantsService();
    const g = await as(ctx({}), () => svc.grantPower({ userId: "team-1", module: "SEO", action: "EDIT", tenantId: "tenant-a", reason: "owns SEO" }));
    expect(g.id).toBe("g-1");
    await expect(as(ctx({}), () => svc.grantPower({ userId: "team-1", module: "SEO", action: "EDIT", tenantId: "tenant-a", reason: "again" })))
      .rejects.toThrow(/already holds/);
    await expect(as(ctx({}), () => svc.grantPower({ userId: "team-1", module: "FINANCE", action: "EDIT", reason: "x" })))
      .rejects.toThrow(/Invalid power/);
    await expect(as(ctx({}), () => svc.grantPower({ userId: "team-1", module: "SEO", action: "VIEW", tenantId: "nope", reason: "x" })))
      .rejects.toThrow(/tenant does not exist/);
    await expect(as(ctx({}), () => svc.grantPower({ userId: "client-1", module: "SEO", action: "VIEW", reason: "x" })))
      .rejects.toThrow(/Team \/ Account Manager/);
    await expect(as(ctx({ userId: "admin-1", role: "ADMIN" }), () =>
      svc.grantPower({ userId: "team-1", module: "ADS", action: "VIEW", reason: "x" }))).rejects.toThrow(/Super Admin only/);
    const revoked = await as(ctx({}), () => svc.revokePower("g-1", "rotated", "team-1"));
    expect(revoked.revokedAt).toBeInstanceOf(Date);
    const again = await as(ctx({}), () => svc.revokePower("g-1", "rotated", "team-1"));
    expect(again.revokedAt).toEqual(revoked.revokedAt);
    expect(audits.length).toBeGreaterThanOrEqual(2);
    // Run20 E: auth audit writers chain (no genesis fork) — second
    // entry's prevHash is the first entry's entryHash.
    expect(audits[0].prevHash).toBeNull();
    expect(audits[1].prevHash).toBe(audits[0].entryHash);
  });
});

describe("break-glass two-step authenticated approval", () => {
  function installBg() {
    const store = new Map<string, Record<string, unknown>>();
    const audits: Record<string, unknown>[] = [];
    const users: Record<string, unknown> = {
      "sa-1": { id: "sa-1", role: "SUPER_ADMIN", isActive: true },
      "admin-1": { id: "admin-1", role: "ADMIN", isActive: true },
      "admin-2": { id: "admin-2", role: "ADMIN", isActive: true },
      "team-1": { id: "team-1", role: "TEAM", isActive: true },
    };
    install({
      user: {
        findUnique: async ({ where }: { where: { id: string } }) => users[where.id] ?? null,
        findMany: async () => [{ id: "sa-1" }],
      },
      tenant: { findUnique: async ({ where }: { where: { id: string } }) => (where.id === "tenant-a" ? { id: "tenant-a" } : null) },
      breakGlassGrant: {
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const g = { id: "bg-1", createdAt: new Date(), revokedAt: null, ...data };
          store.set("bg-1", g); return g;
        },
        findUnique: async ({ where }: { where: { id: string } }) => store.get(where.id) ?? null,
        update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const g = store.get(where.id)!; Object.assign(g, data); return g;
        },
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          const g = store.get(where.id as string);
          if (!g || g.status !== where.status || g.revokedAt) return { count: 0 };
          Object.assign(g, data); return { count: 1 };
        },
        findMany: async () => [...store.values()],
      },
      auditLog: {
        create: async ({ data }: { data: Record<string, unknown> }) => { audits.push(data); return data; },
        findMany: async () => audits,
        findFirst: async ({ where }: { where: { eventId?: string } }) => audits.find((a) => a.eventId === where.eventId) ?? null,
      },
      notification: { create: async ({ data }: { data: unknown }) => data },
    });
    return { store, audits };
  }
  const request = (svc: BreakGlassService) => as(ctx({}), () => svc.createGrant({
    holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "tenant-a",
    reason: "incident", incidentId: "INC-1",
  }));
  it("REQUESTED is unusable; only named approver with fresh hwk activates; use audited; review closes", async () => {
    const { store, audits } = installBg();
    const svc = new BreakGlassService();
    const grant = await request(svc);
    expect(grant.status).toBe("REQUESTED");
    const holderCtx = ctx({ userId: "team-1", role: "TEAM", accessibleTenantIds: ["tenant-a"] });
    await expect(as(holderCtx, () => svc.assertGrantAllows("bg-1", "VIEW_CLIENT", { scopeType: "CLIENT", scopeId: "tenant-a" })))
      .rejects.toThrow(/not active/);
    // Wrong approver (authenticated Admin, but not the named one)
    await expect(as(ctx({ userId: "admin-2", role: "ADMIN", accessibleTenantIds: null }), () => svc.approveGrant("bg-1")))
      .rejects.toThrow(/named second approver/);
    // Named approver without hwk
    await expect(as(ctx({ userId: "admin-1", role: "ADMIN", authMethods: ["otp"] }), () => svc.approveGrant("bg-1")))
      .rejects.toThrow(/hardware-MFA/);
    // Named approver, hwk but stale auth_time
    await expect(as(ctx({ userId: "admin-1", role: "ADMIN", authTimeSec: nowSec() - 3600 }), () => svc.approveGrant("bg-1")))
      .rejects.toThrow(/fresh hardware-MFA/);
    // Creator cannot approve (not the named approver)
    await expect(as(ctx({}), () => svc.approveGrant("bg-1"))).rejects.toThrow(/named second approver/);
    // Correct approval
    const approved = await as(ctx({ userId: "admin-1", role: "ADMIN" }), () => svc.approveGrant("bg-1"));
    expect(approved.status).toBe("ACTIVE");
    expect(approved.approvedAt).toBeInstanceOf(Date);
    // Double approval denied
    await expect(as(ctx({ userId: "admin-1", role: "ADMIN" }), () => svc.approveGrant("bg-1")))
      .rejects.toThrow(/not awaiting approval/);
    // Holder can now use; use writes audit
    await as(holderCtx, () => svc.assertGrantAllows("bg-1", "VIEW_CLIENT", { scopeType: "CLIENT", scopeId: "tenant-a" }));
    expect(audits.some((a) => a.action === "BREAK_GLASS_USED")).toBe(true);
    expect(audits.some((a) => a.action === "BREAK_GLASS_APPROVED")).toBe(true);
    // Forbidden action still denied under ACTIVE grant
    await expect(as(holderCtx, () => svc.assertGrantAllows("bg-1", "CHANGE_ROLES", { scopeType: "CLIENT", scopeId: "tenant-a" })))
      .rejects.toThrow(/never/);
    // Revoke + review
    await as(ctx({}), () => svc.revokeGrant("bg-1", "incident closed"));
    expect(store.get("bg-1")!.status).toBe("REVOKED");
    const reviewed = await as(ctx({}), () => svc.reviewGrant("bg-1", "used once, legitimate"));
    expect(reviewed.status).toBe("REVIEWED");
  });
  it("creator without hwk / stale auth cannot even request", async () => {
    installBg();
    const svc = new BreakGlassService();
    await expect(as(ctx({ authMethods: [] }), () => svc.createGrant({
      holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "tenant-a",
      reason: "x", incidentId: "INC-2",
    }))).rejects.toThrow(/hardware-MFA/);
    await expect(as(ctx({ authTimeSec: nowSec() - 3600 }), () => svc.createGrant({
      holderId: "team-1", approverId: "admin-1", scopeType: "CLIENT", scopeId: "tenant-a",
      reason: "x", incidentId: "INC-2",
    }))).rejects.toThrow(/fresh hardware-MFA/);
  });
  it("policy approval validator: expired request denied", () => {
    const grant = {
      status: "REQUESTED", holderId: "team-1", approverId: "admin-1",
      scopeType: "CLIENT" as const, scopeId: "tenant-a", reason: "x", incidentId: "I",
      createdAt: new Date(Date.now() - 7200_000), expiresAt: new Date(Date.now() - 3600_000), revokedAt: null,
    };
    expect(() => validateBreakGlassApproval(grant,
      { userId: "admin-1", role: "ADMIN", isActive: true, authMethods: ["hwk"], authTimeSec: nowSec() }))
      .toThrow(/expired before approval/);
  });
});

describe("offboarding + revocation + back-channel logout", () => {
  it("offboard revokes everything atomically incl. pending approvals", async () => {
    const calls: string[] = [];
    const upd = (name: string, count: number) => async () => { calls.push(name); return { count }; };
    install({
      user: {
        findUnique: async () => ({ id: "team-1", role: "TEAM", isActive: true }),
        update: async () => { calls.push("user.update"); return {}; },
      },
      powerGrant: { updateMany: upd("powerGrant", 2) },
      clientAssignment: { updateMany: upd("assignment", 1) },
      vaultAccess: { updateMany: upd("vault", 1) },
      previewSession: { updateMany: upd("preview", 1) },
      breakGlassGrant: { updateMany: upd("breakGlass", 1) },
      auditLog: { create: async () => { calls.push("audit"); return {}; }, findMany: async () => [], findFirst: async () => null },
    });
    const svc = new OffboardingService();
    const out = await as(ctx({}), () => svc.offboardMember("team-1", "left agency"));
    expect(out.isActive).toBe(false);
    expect(out.powerGrantsRevoked).toBe(2);
    expect(out.breakGlassHeldRevoked).toBe(1);
    expect(out.breakGlassApprovalsRevoked).toBe(1);
    expect(calls[calls.length - 1]).toBe("audit");
    await expect(as(ctx({ userId: "admin-1", role: "ADMIN" }), () => svc.offboardMember("team-1", "x")))
      .rejects.toThrow(/Super Admin only/);
  });
  it("logout token validation: events/nonce/staleness", async () => {
    const mk = (claims: Record<string, unknown>, iat = nowSec()) =>
      new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
        .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("kc-team-1")
        .setIssuedAt(iat).sign(privateKey);
    const good = await mk({ sid: "sid-1", events: { "http://schemas.openid.net/event/backchannel-logout": {} } });
    await expect(verifyLogoutToken(good, CONFIG, jwks)).resolves.toMatchObject({ subject: "kc-team-1", sessionId: "sid-1" });
    await expect(verifyLogoutToken(await mk({ sid: "s", events: {} }), CONFIG, jwks)).rejects.toThrow(/no back-channel/);
    await expect(verifyLogoutToken(await mk({ sid: "s", nonce: "n", events: { "http://schemas.openid.net/event/backchannel-logout": {} } }), CONFIG, jwks))
      .rejects.toThrow(/nonce/);
    await expect(verifyLogoutToken(await mk({ sid: "s", events: { "http://schemas.openid.net/event/backchannel-logout": {} } }, nowSec() - 3600), CONFIG, jwks))
      .rejects.toThrow(/stale/);
  });
  it("back-channel logout writes RevokedSession for the mapped user", async () => {
    process.env.KEYCLOAK_URL = "http://localhost:8080"; process.env.KEYCLOAK_REALM = "agency-os";
    process.env.KEYCLOAK_AUDIENCE = "agency-os-api";
    let upserted: Record<string, unknown> | undefined;
    install({
      user: { findUnique: async () => ({ id: "team-1", keycloakId: "kc-team-1", role: "TEAM" }) },
      revokedSession: { upsert: async (a: Record<string, unknown>) => { upserted = a; return a; } },
      auditLog: { create: async () => ({}), findMany: async () => [], findFirst: async () => null },
    });
    const token = await new SignJWT({ sid: "sid-77", events: { "http://schemas.openid.net/event/backchannel-logout": {} } })
      .setProtectedHeader({ alg: "RS256", kid: "test-key-1" })
      .setIssuer(ISSUER).setAudience("agency-os-api").setSubject("kc-team-1")
      .setIssuedAt(nowSec()).sign(privateKey);
    const svc = new RevocationService({ log: async () => undefined } as never);
    await expect(svc.handleBackchannelLogout(token, jwks)).resolves.toEqual({ revoked: true });
    expect(JSON.stringify(upserted)).toContain("sid-77");
  });
});
