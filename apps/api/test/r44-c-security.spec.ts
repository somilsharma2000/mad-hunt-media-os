// R44 Team C — security/data-mix, auth/policy/guards surface only.
// Fail-closed regressions: vendor tenant omission, unknown client
// contact, break-glass ACTIVE-without-approval / null status /
// forbidden-action spelling, malformed optional grant fields that
// previously coerced to broader defaults, identity shape/scope
// padding, OIDC config/timestamp shape, preview blank ids + use.
import { decide, assertBreakGlassAllows, validateBreakGlassApproval, validateBreakGlassCreation, type Actor } from "../src/auth/policy";
import { assertIdentityShape, resolveAccessibleScope } from "../src/auth/identity";
import { AuthController } from "../src/auth/auth.controller";
import { BreakGlassService } from "../src/auth/break-glass.service";
import { oidcConfigFromEnv } from "../src/auth/oidc";
import { assertPreviewSessionUsable } from "../src/auth/preview-session";
import { tenantContextStorage } from "../src/tenancy/tenant-context";

const A = "tenant-a"; const B = "tenant-b";
const NOW = new Date("2026-12-09T12:00:00Z");

describe("R44-C vendor + client contact fail-closed", () => {
  const vendor: Actor = { userId: "v1", role: "VENDOR", tenantId: A, accessibleTenantIds: [], isActive: true };
  it("vendor request omitting tenantId is denied even as assignee; own tenant allowed", () => {
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", assigneeIds: ["v1"] }, NOW).allow).toBe(false);
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: null, assigneeIds: ["v1"] }, NOW).allow).toBe(false);
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: B, assigneeIds: ["v1"] }, NOW).allow).toBe(false);
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: A, assigneeIds: ["v1"] }, NOW).allow).toBe(true);
  });
  it("client ticket-create requires a known non-viewer contact", () => {
    const client = (contactType: string | null): Actor => ({
      userId: "c1", role: "CLIENT", tenantId: A, accessibleTenantIds: [A], isActive: true, contactType,
    });
    for (const bad of [null, "VIEWER", "WIZARD", "owner", ""]) {
      expect(decide(client(bad), { module: "TICKETS", action: "CREATE", tenantId: A }, NOW).allow).toBe(false);
    }
    for (const ok of ["OWNER", "APPROVER", "BILLING", "STAFF"]) {
      expect(decide(client(ok), { module: "TICKETS", action: "CREATE", tenantId: A }, NOW).allow).toBe(true);
    }
  });
});

describe("R44-C break-glass use/approval/creation shape", () => {
  const active = {
    status: "ACTIVE", holderId: "h1", approverId: "ap1",
    scopeType: "CLIENT" as const, scopeId: A, reason: "r", incidentId: "I",
    createdAt: new Date(NOW.getTime() - 3600e3), approvedAt: new Date(NOW.getTime() - 1800e3),
    expiresAt: new Date(NOW.getTime() + 3600e3), revokedAt: null,
  };
  const use = { userId: "h1", action: "VIEW_CLIENT", scopeType: "CLIENT" as const, scopeId: A };
  it("ACTIVE without approvedAt, null status, blank/wildcard scope all deny; valid allows", () => {
    expect(() => assertBreakGlassAllows(active, use, NOW)).not.toThrow();
    expect(() => assertBreakGlassAllows({ ...active, approvedAt: null }, use, NOW)).toThrow(/never approved/);
    expect(() => assertBreakGlassAllows({ ...active, status: null }, use, NOW)).toThrow(/not active/);
    expect(() => assertBreakGlassAllows({ ...active, scopeId: " " }, { ...use, scopeId: " " }, NOW)).toThrow(/outside/);
    expect(() => assertBreakGlassAllows({ ...active, scopeId: "*" }, { ...use, scopeId: "*" }, NOW)).toThrow(/outside/);
    expect(() => assertBreakGlassAllows({ ...active, holderId: "" }, { ...use, userId: "" }, NOW)).toThrow(/another holder/);
  });
  it("forbidden actions deny under spelling variants", () => {
    for (const action of ["CHANGE_ROLES", "change_roles", "change-roles", "change roles", " Hard-Delete "]) {
      expect(() => assertBreakGlassAllows(active, { ...use, action }, NOW)).toThrow(/never/);
    }
  });
  it("creation rejects unknown scopeType and padded ids; approval rejects corrupt rows", () => {
    const base = {
      creatorId: "sa", creatorRole: "SUPER_ADMIN" as const, holderId: "h1", holderActive: true,
      approverId: "ap1", approverActive: true, scopeType: "CLIENT" as const, scopeId: A,
      reason: "r", incidentId: "I", holderRole: "TEAM", approverRole: "ADMIN",
      creatorAuthMethods: ["hwk"], creatorAuthTimeSec: NOW.getTime() / 1000,
    };
    expect(() => validateBreakGlassCreation(base, NOW)).not.toThrow();
    expect(() => validateBreakGlassCreation({ ...base, scopeType: "EVERYTHING" as never }, NOW)).toThrow(/scopeType/);
    expect(() => validateBreakGlassCreation({ ...base, scopeId: ` ${A} ` }, NOW)).toThrow(/exactly one/);
    expect(() => validateBreakGlassCreation({ ...base, holderId: " h1" }, NOW)).toThrow(/exact/);
    const requested = { ...active, status: "REQUESTED", approvedAt: null };
    const approver = { userId: "ap1", role: "ADMIN", isActive: true, authMethods: ["hwk"], authTimeSec: NOW.getTime() / 1000 };
    expect(() => validateBreakGlassApproval(requested, approver, NOW)).not.toThrow();
    expect(() => validateBreakGlassApproval({ ...requested, scopeId: "*" }, approver, NOW)).toThrow(/invalid scope/);
    expect(() => validateBreakGlassApproval(
      { ...requested, createdAt: new Date(NOW.getTime() + 3600e3) }, approver, NOW,
    )).toThrow(/invalid timestamps/);
  });
  it("preview context cannot perform a break-glass use (audit mutation)", async () => {
    const svc = new BreakGlassService();
    await tenantContextStorage.run({
      userId: "h1", keycloakId: "kc-h1", role: "TEAM", tenantId: null,
      accessibleTenantIds: [A], isActive: true, isPreview: true,
      previewExpiresAt: new Date(Date.now() + 3600e3),
    }, async () => {
      await expect(svc.assertGrantAllows("bg1", "VIEW_CLIENT", { scopeType: "CLIENT", scopeId: A }))
        .rejects.toThrow(/preview sessions are read-only/);
    });
  });
});

describe("R44-C controller optional-field coercion", () => {
  it("malformed tenantId / requestedHours reject instead of widening", async () => {
    let grantCalls = 0; let bgCalls = 0;
    const grants = { grantPower: async (i: unknown) => { grantCalls++; return i; } };
    const bg = { createGrant: async (i: unknown) => { bgCalls++; return i; } };
    const ctrl = new AuthController(grants as never, bg as never, {} as never, {} as never);
    await expect(ctrl.grantPower("m1", { module: "SEO", action: "VIEW", reason: "r", tenantId: 123 }))
      .rejects.toThrow(/tenantId/);
    await expect(ctrl.grantPower("m1", { module: "SEO", action: "VIEW", reason: "r", tenantId: "  " }))
      .rejects.toThrow(/tenantId/);
    expect(grantCalls).toBe(0);
    await expect(ctrl.grantPower("m1", { module: "SEO", action: "VIEW", reason: "r" }))
      .resolves.toMatchObject({ tenantId: null });
    const body = { holderId: "h1", approverId: "ap1", scopeType: "CLIENT", scopeId: A, reason: "r", incidentId: "I" };
    await expect(ctrl.requestBreakGlass({ ...body, requestedHours: "1" })).rejects.toThrow(/requestedHours/);
    await expect(ctrl.requestBreakGlass({ ...body, requestedHours: Number.NaN })).rejects.toThrow(/requestedHours/);
    expect(bgCalls).toBe(0);
  });
});

describe("R44-C identity shape/scope + oidc config + preview ids", () => {
  it("padded tenant identity denied; padded assignment/BG ids dropped from scope", () => {
    expect(() => assertIdentityShape({ role: "CLIENT", tenantId: " tenant-a " })).toThrow(/malformed/);
    expect(() => assertIdentityShape({ role: "VENDOR", tenantId: " " })).toThrow(/malformed/);
    expect(() => assertIdentityShape({ role: "CLIENT", tenantId: A })).not.toThrow();
    const scope = resolveAccessibleScope(
      { id: "t1", role: "TEAM", tenantId: null },
      [{ tenantId: A }, { tenantId: ` ${B} ` }, { tenantId: " " }], [], [` ${B}`, B],
    );
    expect(scope.assignedTenantIds).toEqual([A]);
    expect(scope.accessibleTenantIds).toEqual([A, B]);
  });
  it("KEYCLOAK_URL with credentials/query/fragment is a config error", () => {
    const env = { KEYCLOAK_REALM: "agency" };
    for (const url of ["https://user:pass@kc.example", "https://kc.example?x=1", "https://kc.example#frag"]) {
      expect(() => oidcConfigFromEnv({ ...env, KEYCLOAK_URL: url })).toThrow(/must not carry/);
    }
    expect(oidcConfigFromEnv({ ...env, KEYCLOAK_URL: "https://kc.example" }).issuer)
      .toBe("https://kc.example/realms/agency");
  });
  it("preview blank ids never match into a session", () => {
    const session = {
      id: "s1", adminId: "", targetUserId: "t1", readOnly: true,
      expiresAt: new Date(Date.now() + 3600e3), endedAt: null,
    };
    expect(() => assertPreviewSessionUsable({
      session, target: { id: "t1", role: "TEAM", isActive: true }, adminId: "",
    })).toThrow(/malformed/);
  });
});
