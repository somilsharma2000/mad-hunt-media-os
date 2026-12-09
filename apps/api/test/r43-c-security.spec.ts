// R43 Team C — tenant isolation / data-mix, fake/stub only, no live DB.
// Cross-tenant denied proofs for the policy.ts surface (which previously
// dropped assignedTenantIds, letting break-glass widen every module),
// exact-tenant decision grants, vendor tenant binding, unknown-role
// scope, and rate-limit classification. Break-glass audit naming/conferral
// is Team B R43-B (path-named only, query/body/list fail closed) — overlap noted.
import { actorFromContext, decide, type Actor, type GrantLike } from "../src/auth/policy";
import { resolveAccessibleScope } from "../src/auth/identity";
import { classifyRoute, securityHeaders } from "../src/security/http-hardening";
import type { TenantContext } from "../src/tenancy/tenant-context";

const A = "tenant-a"; const B = "tenant-b"; const C = "tenant-c";
const grant = (userId: string, module: GrantLike["module"], action: GrantLike["action"], tenantId: string | null): GrantLike =>
  ({ userId, module, action, tenantId, expiresAt: null, revokedAt: null });
// Assigned A; B reachable only via break-glass (merged accessible list).
const amBg: Actor = {
  userId: "am1", role: "ACCOUNT_MANAGER", tenantId: null,
  accessibleTenantIds: [A, B], assignedTenantIds: [A], isActive: true,
};
const teamBg: Actor = { ...amBg, userId: "team1", role: "TEAM" };

describe("R43-C break-glass scope on policy surface", () => {
  it("AM view floor does not leak CRM/APPROVALS/REPORTS on break-glass tenant", () => {
    for (const module of ["CRM", "APPROVALS", "REPORTS"] as const) {
      expect(decide(amBg, { module, action: "VIEW", tenantId: B }).allow).toBe(false);
      expect(decide(amBg, { module, action: "VIEW", tenantId: A }).allow).toBe(true);
    }
    // Scoped work still works on the break-glass tenant.
    expect(decide(amBg, { module: "PROJECTS", action: "VIEW", tenantId: B }).allow).toBe(true);
    expect(decide(amBg, { module: "TICKETS", action: "VIEW", tenantId: B }).allow).toBe(true);
  });
  it("live grant (even tenant-pinned) cannot widen money/specialist on break-glass tenant", () => {
    const fin = { ...teamBg, grants: [grant("team1", "FINANCE", "FINANCE_VIEW", B)] };
    expect(decide(fin, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: B }).allow).toBe(false);
    const seo = { ...teamBg, grants: [grant("team1", "SEO", "VIEW", B)] };
    expect(decide(seo, { module: "SEO", action: "VIEW", tenantId: B }).allow).toBe(false);
    // Same grants on the assigned tenant work; project grant works on B.
    const finA = { ...teamBg, grants: [grant("team1", "FINANCE", "FINANCE_VIEW", A)] };
    expect(decide(finA, { module: "FINANCE", action: "FINANCE_VIEW", tenantId: A }).allow).toBe(true);
    const proj = { ...teamBg, grants: [grant("team1", "PROJECTS", "EDIT", B)] };
    expect(decide(proj, { module: "PROJECTS", action: "EDIT", tenantId: B }).allow).toBe(true);
  });
  it("unrelated tenant C denied everywhere; actorFromContext fails closed without assigned list", () => {
    expect(decide(amBg, { module: "PROJECTS", action: "VIEW", tenantId: C }).allow).toBe(false);
    const ctx: TenantContext = {
      userId: "am1", keycloakId: "kc-am1", role: "ACCOUNT_MANAGER", tenantId: null,
      accessibleTenantIds: [A], isActive: true, // assignedTenantIds absent
    };
    const actor = actorFromContext(ctx);
    expect(actor.assignedTenantIds).toEqual([]);
    expect(decide(actor, { module: "CRM", action: "VIEW", tenantId: A }).allow).toBe(false);
    expect(decide(actor, { module: "PROJECTS", action: "VIEW", tenantId: A }).allow).toBe(true);
  });
});

describe("R43-C exact-tenant decision grants (E1 on policy surface)", () => {
  it("null-tenant APPROVE/PUBLISH denied; exact+assigned allowed; exact on B denied", () => {
    const nullApprove = { ...teamBg, grants: [grant("team1", "APPROVALS", "APPROVE", null)] };
    expect(decide(nullApprove, { module: "APPROVALS", action: "APPROVE", tenantId: A }).allow).toBe(false);
    const exactApprove = { ...teamBg, grants: [grant("team1", "APPROVALS", "APPROVE", A)] };
    expect(decide(exactApprove, { module: "APPROVALS", action: "APPROVE", tenantId: A }).allow).toBe(true);
    const nullPublish = { ...teamBg, grants: [grant("team1", "REPORTS", "PUBLISH", null)] };
    expect(decide(nullPublish, { module: "REPORTS", action: "PUBLISH", tenantId: A }).allow).toBe(false);
    const exactPublishB = { ...teamBg, grants: [grant("team1", "REPORTS", "PUBLISH", B)] };
    expect(decide(exactPublishB, { module: "REPORTS", action: "PUBLISH", tenantId: B }).allow).toBe(false);
  });
});

describe("R43-C vendor + unknown role cross-tenant denied", () => {
  it("vendor assignee on another tenant's task denied; own tenant allowed", () => {
    const vendor: Actor = {
      userId: "v1", role: "VENDOR", tenantId: A, accessibleTenantIds: [], isActive: true,
    };
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: B, assigneeIds: ["v1"] }).allow).toBe(false);
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: A, assigneeIds: ["v1"] }).allow).toBe(true);
    expect(decide(vendor, { module: "PROJECTS", action: "VIEW", tenantId: A, assigneeIds: ["other"] }).allow).toBe(false);
  });
  it("client cross-tenant denied; unknown role inherits no assignment/BG scope", () => {
    const client: Actor = {
      userId: "c1", role: "CLIENT", tenantId: A, accessibleTenantIds: [A],
      isActive: true, contactType: "OWNER",
    };
    expect(decide(client, { module: "PROJECTS", action: "VIEW", tenantId: B }).allow).toBe(false);
    const scope = resolveAccessibleScope(
      { id: "x1", role: "WIZARD", tenantId: null },
      [{ tenantId: A }], [], [B],
    );
    expect(scope.accessibleTenantIds).toEqual([]);
    expect(scope.assignedTenantIds).toEqual([]);
  });
});

describe("R43-C rate-limit/CSP floor", () => {
  it("artefacts sensitive; HEAD health exempt; API CSP has no unsafe-inline", () => {
    expect(classifyRoute("GET", "/api/artefacts/file-1/preview")).toBe("sensitive");
    expect(classifyRoute("HEAD", "/health")).toBe("exempt");
    expect(classifyRoute("POST", "/health")).toBe("general");
    const csp = securityHeaders({ hsts: true })["Content-Security-Policy"];
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain("unsafe-inline");
  });
});
