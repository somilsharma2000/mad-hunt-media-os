// apps/api/test/foundation.spec.ts
// Foundation policy/audit/health negative tests — pure functions, dummy data
// only, no DB/Keycloak. These prove policy-level enforcement; DB/RLS and live
// Keycloak behaviour are NOT proven here (migration is hand-written, unapplied).
import { decide, applyOffboarding, validateBreakGlassCreation, assertBreakGlassAllows, Actor, GrantLike } from "../src/auth/policy";
import { InMemoryAuditLog, verifyAuditChain, buildAuditEntry } from "../src/audit/audit";
import { evaluateReadiness } from "../src/health/readiness";
import { tenantContextStorage, assertTenantAccess, getTenantContext } from "../src/tenancy/tenant-context";

const NOW = new Date("2026-12-08T12:00:00Z");
const A = "tenant-a";
const B = "tenant-b";

function actor(partial: Partial<Actor>): Actor {
  return {
    userId: "u1", role: "TEAM", tenantId: null,
    accessibleTenantIds: [A], isActive: true, grants: [], ...partial,
  };
}
function grant(partial: Partial<GrantLike>): GrantLike {
  return {
    userId: "u1", module: "SEO", action: "EDIT", tenantId: A,
    expiresAt: null, revokedAt: null, ...partial,
  };
}

describe("negative isolation / RBAC", () => {
  it("client cannot reach another tenant, even published", () => {
    const c = actor({ role: "CLIENT", tenantId: A, accessibleTenantIds: [A], contactType: "OWNER" });
    expect(decide(c, { module: "REPORTS", action: "VIEW", tenantId: B, status: "PUBLISHED" }, NOW).allow).toBe(false);
    expect(decide(c, { module: "REPORTS", action: "VIEW", tenantId: A, status: "PUBLISHED" }, NOW).allow).toBe(true);
  });
  it("client draft invisibility at policy level (report + handoff states)", () => {
    const c = actor({ role: "CLIENT", tenantId: A, accessibleTenantIds: [A], contactType: "OWNER" });
    for (const status of ["DRAFT", "IN_REVIEW", "CHANGES_REQUESTED", "APPROVED", "SUPERSEDED"]) {
      expect(decide(c, { module: "REPORTS", action: "VIEW", tenantId: A, status }, NOW).allow).toBe(false);
    }
  });
  it("team unassigned tenant denied even with a grant naming it", () => {
    const t = actor({ grants: [grant({ tenantId: B })] });
    expect(decide(t, { module: "SEO", action: "EDIT", tenantId: B }, NOW).allow).toBe(false);
  });
  it("vendor: assigned task only, never tenant-wide or money", () => {
    const v = actor({ role: "VENDOR", tenantId: A, accessibleTenantIds: [] });
    expect(decide(v, { module: "PROJECTS", action: "VIEW", tenantId: A, assigneeIds: ["u1"] }, NOW).allow).toBe(true);
    expect(decide(v, { module: "PROJECTS", action: "VIEW", tenantId: A, assigneeIds: ["other"] }, NOW).allow).toBe(false);
    expect(decide(v, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: A, assigneeIds: ["u1"] }, NOW).allow).toBe(false);
  });
  it("auditor read-only; inactive user denied everything incl. SA-shaped actor", () => {
    const aud = actor({ role: "AUDITOR", accessibleTenantIds: null });
    expect(decide(aud, { module: "REPORTS", action: "VIEW", tenantId: B }, NOW).allow).toBe(true);
    expect(decide(aud, { module: "REPORTS", action: "EDIT", tenantId: B }, NOW).allow).toBe(false);
    const off = actor({ role: "SUPER_ADMIN", accessibleTenantIds: null, isActive: false });
    expect(decide(off, { module: "CRM", action: "VIEW", tenantId: A }, NOW).allow).toBe(false);
  });
  it("tenant context: no context denies; vendor tenant scope denies; client cross-tenant denies", () => {
    expect(() => getTenantContext()).toThrow(/DENIED/);
    tenantContextStorage.run(
      { userId: "v", keycloakId: "k", role: "VENDOR", tenantId: A, accessibleTenantIds: [] },
      () => expect(() => assertTenantAccess(A)).toThrow(/vendors/),
    );
    tenantContextStorage.run(
      { userId: "c", keycloakId: "k", role: "CLIENT", tenantId: A, accessibleTenantIds: [A, B] },
      () => expect(() => assertTenantAccess(B)).toThrow(/own tenant/),
    );
  });
});

describe("Admin zero money / specialist finance view-only", () => {
  it("admin denied finance even with a FINANCE_VIEW grant; allowed non-money agency-wide", () => {
    const admin = actor({
      role: "ADMIN", accessibleTenantIds: null,
      grants: [grant({ module: "FINANCE", action: "FINANCE_VIEW", tenantId: null })],
    });
    expect(decide(admin, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: A }, NOW).allow).toBe(false);
    expect(decide(admin, { module: "PROJECTS", action: "EDIT", tenantId: B }, NOW).allow).toBe(true);
    expect(decide(admin, { module: "INTEGRATIONS", action: "VIEW", tenantId: A }, NOW).allow).toBe(false);
    expect(decide(admin, { module: "USERS", action: "EDIT", tenantId: null }, NOW).allow).toBe(false);
  });
  it("specialist finance: view-only via live grant on assigned client; writes/invalid pairs denied", () => {
    const seo = actor({
      specialistType: "SEO",
      grants: [grant({ module: "FINANCE", action: "FINANCE_VIEW" })],
    });
    expect(decide(seo, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: A }, NOW).allow).toBe(true);
    expect(decide(seo, { module: "FINANCE", action: "EDIT", tenantId: A }, NOW).allow).toBe(false);
    expect(decide(seo, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: B }, NOW).allow).toBe(false);
    const noGrant = actor({ specialistType: "SEO" });
    expect(decide(noGrant, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: A }, NOW).allow).toBe(false);
  });
  it("client money contact gate: STAFF/VIEWER denied, BILLING allowed own tenant", () => {
    for (const [contactType, expected] of [["STAFF", false], ["VIEWER", false], ["BILLING", true], ["OWNER", true]] as const) {
      const c = actor({ role: "CLIENT", tenantId: A, accessibleTenantIds: [A], contactType });
      expect(decide(c, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: A }, NOW).allow).toBe(expected);
    }
  });
});

describe("grant expiry / revocation / AM partial assignment", () => {
  it("expired and revoked grants are dead; live grant works", () => {
    const req = { module: "SEO", action: "EDIT", tenantId: A } as const;
    expect(decide(actor({ grants: [grant({})] }), req, NOW).allow).toBe(true);
    expect(decide(actor({ grants: [grant({ expiresAt: new Date(NOW.getTime() - 1) })] }), req, NOW).allow).toBe(false);
    expect(decide(actor({ grants: [grant({ expiresAt: NOW })] }), req, NOW).allow).toBe(false);
    expect(decide(actor({ grants: [grant({ revokedAt: NOW })] }), req, NOW).allow).toBe(false);
    // Grant held by someone else never counts.
    expect(decide(actor({ grants: [grant({ userId: "other" })] }), req, NOW).allow).toBe(false);
  });
  it("AM partial assignment: view floor on assigned, nothing on unassigned, writes need grant", () => {
    const am = actor({ role: "ACCOUNT_MANAGER", accessibleTenantIds: [A] });
    expect(decide(am, { module: "REPORTS", action: "VIEW", tenantId: A }, NOW).allow).toBe(true);
    expect(decide(am, { module: "REPORTS", action: "VIEW", tenantId: B }, NOW).allow).toBe(false);
    expect(decide(am, { module: "REPORTS", action: "PUBLISH", tenantId: A }, NOW).allow).toBe(false);
    const amGrant = actor({
      role: "ACCOUNT_MANAGER", accessibleTenantIds: [A],
      grants: [grant({ module: "REPORTS", action: "PUBLISH" })],
    });
    expect(decide(amGrant, { module: "REPORTS", action: "PUBLISH", tenantId: A }, NOW).allow).toBe(true);
    expect(decide(amGrant, { module: "REPORTS", action: "PUBLISH", tenantId: B }, NOW).allow).toBe(false);
  });
  it("offboarding revokes grants + assignments + sessions; decision then denies", () => {
    const result = applyOffboarding(
      {
        userId: "u1",
        grants: [grant({}), grant({ userId: "other" })],
        assignments: [
          { userId: "u1", tenantId: A, unassignedAt: null },
          { userId: "other", tenantId: A, unassignedAt: null },
        ],
      },
      NOW,
    );
    expect(result.isActive).toBe(false);
    expect(result.sessionsRevokedBefore).toEqual(NOW);
    expect(result.grants[0].revokedAt).toEqual(NOW);
    expect(result.grants[1].revokedAt).toBeNull();
    expect(result.assignments[0].unassignedAt).toEqual(NOW);
    expect(result.assignments[1].unassignedAt).toBeNull();
  });
  it("preview: read-only and expiry enforced", () => {
    const p = actor({ isPreview: true, previewExpiresAt: new Date(NOW.getTime() + 60000), grants: [grant({})] });
    expect(decide(p, { module: "SEO", action: "EDIT", tenantId: A }, NOW).allow).toBe(false);
    const expired = actor({ isPreview: true, previewExpiresAt: NOW, grants: [grant({ module: "SEO", action: "VIEW" })] });
    expect(decide(expired, { module: "SEO", action: "VIEW", tenantId: A }, NOW).allow).toBe(false);
  });
});

describe("break-glass expiry / second approver / scope", () => {
  const base = {
    creatorId: "sa", creatorRole: "SUPER_ADMIN" as const,
    holderId: "deputy", holderActive: true,
    approverId: "approver", approverActive: true,
    scopeType: "CLIENT" as const, scopeId: A, reason: "incident", incidentId: "INC-1",
    holderRole: "TEAM", approverRole: "ADMIN", creatorAuthMethods: ["hwk"],
  };
  it("creation: second approver distinct from holder AND creator; scope/reason/incident required; <=24h", () => {
    expect(validateBreakGlassCreation(base, NOW).expiresAt.getTime() - NOW.getTime()).toBe(24 * 3600 * 1000);
    expect(() => validateBreakGlassCreation({ ...base, approverId: "deputy" }, NOW)).toThrow(/second approver/);
    expect(() => validateBreakGlassCreation({ ...base, approverId: "sa" }, NOW)).toThrow(/second approver/);
    expect(() => validateBreakGlassCreation({ ...base, scopeId: "*" }, NOW)).toThrow(/exactly one/);
    expect(() => validateBreakGlassCreation({ ...base, reason: " " }, NOW)).toThrow(/reason/);
    expect(() => validateBreakGlassCreation({ ...base, requestedHours: 25 }, NOW)).toThrow(/24/);
    expect(() => validateBreakGlassCreation({ ...base, holderActive: false }, NOW)).toThrow(/inactive/);
    expect(() => validateBreakGlassCreation({ ...base, creatorRole: "ADMIN" }, NOW)).toThrow(/Super Admin/);
  });
  it("use: expiry, revocation, holder, scope and forbidden actions all deny", () => {
    const g = {
      holderId: "deputy", approverId: "approver", scopeType: "CLIENT" as const, scopeId: A,
      reason: "incident", incidentId: "INC-1",
      createdAt: NOW, expiresAt: new Date(NOW.getTime() + 3600 * 1000), revokedAt: null,
    };
    const use = { userId: "deputy", action: "VIEW_CLIENT", scopeType: "CLIENT" as const, scopeId: A };
    expect(() => assertBreakGlassAllows(g, use, NOW)).not.toThrow();
    expect(() => assertBreakGlassAllows(g, use, new Date(NOW.getTime() + 3600 * 1000))).toThrow(/expired/);
    expect(() => assertBreakGlassAllows({ ...g, revokedAt: NOW }, use, NOW)).toThrow(/revoked/);
    expect(() => assertBreakGlassAllows(g, { ...use, userId: "other" }, NOW)).toThrow(/another holder/);
    expect(() => assertBreakGlassAllows(g, { ...use, scopeId: B }, NOW)).toThrow(/outside/);
    expect(() => assertBreakGlassAllows(g, { ...use, action: "CHANGE_ROLES" }, NOW)).toThrow(/never/);
  });
});

describe("audit append-only", () => {
  it("append hashes before/after, redacts secrets, chains, and is idempotent by eventId", () => {
    const log = new InMemoryAuditLog();
    const e1 = log.append({
      actorId: "sa", action: "ROLE_CHANGED", tenantId: A, targetType: "User", targetId: "u1",
      eventId: "evt-1", detail: { apiToken: "should-not-appear", note: "ok" },
      before: { role: "TEAM", password: "x" }, after: { role: "ADMIN" }, createdAt: NOW,
    });
    const replay = log.append({ actorId: "sa", action: "ROLE_CHANGED", eventId: "evt-1", createdAt: NOW });
    const e2 = log.append({ actorId: "sa", action: "POWER_GRANTED", tenantId: A, createdAt: NOW });
    expect(replay).toBe(e1);
    expect(log.list()).toHaveLength(2);
    expect(e1.detail.apiToken).toBe("[REDACTED]");
    expect(JSON.stringify(log.list())).not.toContain("should-not-appear");
    expect(e1.beforeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(e1.afterHash).toMatch(/^[0-9a-f]{64}$/);
    expect(e2.prevHash).toBe(e1.entryHash);
    expect(log.verify()).toBe(true);
    expect(Object.isFrozen(e1)).toBe(true);
    // No mutation surface exists on the log.
    expect((log as unknown as Record<string, unknown>).update).toBeUndefined();
    expect((log as unknown as Record<string, unknown>).delete).toBeUndefined();
  });
  it("tampering with a copied entry breaks chain verification", () => {
    const e1 = buildAuditEntry({ actorId: "sa", action: "X", createdAt: NOW });
    const tampered = { ...e1, action: "Y" };
    expect(verifyAuditChain([e1])).toBe(true);
    expect(verifyAuditChain([tampered])).toBe(false);
    expect(() => buildAuditEntry({ actorId: "", action: "X" })).toThrow(/actor/);
  });
});

describe("health vs readiness", () => {
  it("ready only when database+queue+auth all ok; anything else is not_ready", () => {
    expect(evaluateReadiness({ database: "ok", queue: "ok", auth: "ok" }).status).toBe("ready");
    expect(evaluateReadiness({ database: "down", queue: "ok", auth: "ok" }).status).toBe("not_ready");
    expect(evaluateReadiness({ database: "ok", queue: "not_configured", auth: "ok" }).status).toBe("not_ready");
    expect(evaluateReadiness({ database: "ok", queue: "ok", auth: "not_configured" }).status).toBe("not_ready");
    expect(evaluateReadiness({ database: "not_checked", queue: "not_checked", auth: "not_checked" }).status).toBe("not_ready");
  });
});
