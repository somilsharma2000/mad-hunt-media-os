// apps/api/test/specialist.spec.ts
// Specialist portals + per-person powers + preview + handoff (D-12–D-17).
// PURE-function tests: no DB, no Keycloak. They run in this sandbox;
// the DB-backed service paths are covered by the same rules through the
// pure modules they call (the service is a thin audited shell).
// A failure here blocks the release, like the isolation suite.
import { ALL_POWERS, isValidPower } from "@agency-os/shared";
import {
  isPowerActive,
  hasPower,
  liveGrants,
  wouldDuplicateLiveGrant,
  revokeGrant,
  everyPowerIsRevocableBySuperAdmin,
} from "../src/specialists/power-grants";
import type { PowerGrantLike } from "../src/specialists/power-grants";
import { assertTransition, decideHandoff, assertHandoffShape } from "../src/specialists/handoff-machine";
import { isPreviewActive, assertPreviewCanStart, assertPreviewMutationBlocked } from "../src/specialists/preview";
import { filterSpecialistDashboard, toSpecialistTaskView } from "../src/specialists/dashboard-filter";
import type { DashboardTaskLike } from "../src/specialists/dashboard-filter";

const NOW = new Date("2026-12-07T19:00:00+05:30");

function grant(over: Partial<PowerGrantLike> = {}): PowerGrantLike {
  return {
    id: "g1",
    userId: "seo-1",
    module: "SEO",
    action: "EDIT",
    tenantId: "tenant-a",
    grantedById: "super-admin",
    reason: "owns SEO for client A",
    grantedAt: new Date("2026-12-01T00:00:00Z"),
    expiresAt: null,
    revokedAt: null,
    revokedById: null,
    revokeReason: null,
    ...over,
  };
}

describe("Per-person power grants (D-13)", () => {
  it("a live grant gives the power; only for its module, action, tenant", () => {
    const grants = [grant()];
    expect(hasPower(grants, { module: "SEO", action: "EDIT", tenantId: "tenant-a" }, { memberActive: true, now: NOW })).toBe(true);
    expect(hasPower(grants, { module: "SEO", action: "EDIT", tenantId: "tenant-b" }, { memberActive: true, now: NOW })).toBe(false);
    expect(hasPower(grants, { module: "DESIGN", action: "EDIT", tenantId: "tenant-a" }, { memberActive: true, now: NOW })).toBe(false);
    expect(hasPower(grants, { module: "SEO", action: "APPROVE", tenantId: "tenant-a" }, { memberActive: true, now: NOW })).toBe(false);
  });

  it("a NULL-tenant grant covers any tenant; a tenant grant never implies agency-wide", () => {
    const grants = [grant({ tenantId: null })];
    expect(hasPower(grants, { module: "SEO", action: "EDIT", tenantId: "tenant-b" }, { memberActive: true, now: NOW })).toBe(true);
    const scoped = [grant({ tenantId: "tenant-a" })];
    expect(hasPower(scoped, { module: "SEO", action: "EDIT", tenantId: null }, { memberActive: true, now: NOW })).toBe(false);
  });

  it("an expired power stops working — expiry is enforced in code, no cleanup job needed", () => {
    const expired = [grant({ expiresAt: new Date("2026-12-06T00:00:00Z") })];
    expect(isPowerActive(expired[0], NOW)).toBe(false);
    expect(hasPower(expired, { module: "SEO", action: "EDIT", tenantId: "tenant-a" }, { memberActive: true, now: NOW })).toBe(false);
    expect(liveGrants(expired, NOW)).toHaveLength(0);
  });

  it("a revoked power stops working and revocation is a timestamp, never a delete", () => {
    const revoked = revokeGrant(grant(), "super-admin", "left the client", NOW);
    expect(revoked.revokedAt).toEqual(NOW);
    expect(revoked.revokeReason).toBe("left the client");
    expect(isPowerActive(revoked, NOW)).toBe(false);
    expect(hasPower([revoked], { module: "SEO", action: "EDIT", tenantId: "tenant-a" }, { memberActive: true, now: NOW })).toBe(false);
    expect(() => revokeGrant(revoked, "super-admin", "again")).toThrow(/already revoked/);
    expect(() => revokeGrant(grant(), "super-admin", "   ")).toThrow(/reason is required/);
  });

  it("a suspended member holds NO power, even a live grant (D-14)", () => {
    expect(hasPower([grant()], { module: "SEO", action: "EDIT", tenantId: "tenant-a" }, { memberActive: false, now: NOW })).toBe(false);
  });

  it("a live duplicate grant is refused in code (the DB unique cannot catch NULL-tenant duplicates)", () => {
    expect(wouldDuplicateLiveGrant([grant({ tenantId: null })], { module: "SEO", action: "EDIT", tenantId: null }, NOW)).toBe(true);
    expect(wouldDuplicateLiveGrant([grant({ expiresAt: new Date("2026-12-06T00:00:00Z") })], { module: "SEO", action: "EDIT", tenantId: "tenant-a" }, NOW)).toBe(false);
  });

  it("FINANCE is view-only by construction: no CREATE/EDIT/APPROVE/PUBLISH on FINANCE, FINANCE_VIEW only there", () => {
    expect(isValidPower("FINANCE", "FINANCE_VIEW")).toBe(true);
    for (const action of ["VIEW", "CREATE", "EDIT", "APPROVE", "PUBLISH"] as const) {
      expect(isValidPower("FINANCE", action)).toBe(false);
    }
    expect(isValidPower("SEO", "FINANCE_VIEW")).toBe(false);
    // An invalid pair can never be held, even if it somehow lands in the data.
    expect(hasPower([grant({ module: "FINANCE", action: "CREATE" })], { module: "FINANCE", action: "CREATE", tenantId: "tenant-a" }, { memberActive: true, now: NOW })).toBe(false);
  });

  it("SUPER ADMIN CAN REVOKE EVERY POWER: every pair in the registry revokes (fails if any power exists that Super Admin cannot see/revoke)", () => {
    expect(ALL_POWERS.length).toBeGreaterThan(0);
    const results = everyPowerIsRevocableBySuperAdmin(NOW);
    expect(results).toHaveLength(ALL_POWERS.length);
    const unrevocable = results.filter((r) => !r.revocable);
    expect(unrevocable).toEqual([]);
  });
});

describe("Handoff state machine (D-16)", () => {
  it("legal path: DRAFT → IN_REVIEW → APPROVED → DELIVERED_TO_CLIENT", () => {
    expect(assertTransition("DRAFT", "SUBMIT")).toBe("IN_REVIEW");
    expect(assertTransition("IN_REVIEW", "APPROVE")).toBe("APPROVED");
    expect(assertTransition("APPROVED", "DELIVER")).toBe("DELIVERED_TO_CLIENT");
  });

  it("CHANGES_REQUESTED loops back to IN_REVIEW, and delivery is terminal", () => {
    expect(assertTransition("IN_REVIEW", "REQUEST_CHANGES")).toBe("CHANGES_REQUESTED");
    expect(assertTransition("CHANGES_REQUESTED", "RESUBMIT")).toBe("IN_REVIEW");
    expect(() => assertTransition("DELIVERED_TO_CLIENT", "SUBMIT")).toThrow(/terminal/);
    expect(() => assertTransition("DRAFT", "APPROVE")).toThrow(/Illegal handoff transition/);
    expect(() => assertTransition("APPROVED", "APPROVE")).toThrow(/Illegal handoff transition/);
  });

  it("self-approval is blocked: owner cannot approve, submitter cannot approve", () => {
    const base = { stage: "IN_REVIEW" as const, ownerId: "seo-1", submittedById: "seo-1", deciderHasApprovePower: true, approvalId: "appr-1" };
    expect(() => decideHandoff({ ...base, deciderId: "seo-1" }, "APPROVE")).toThrow(/Self-approval blocked/);
    expect(() => decideHandoff({ ...base, ownerId: "seo-2", deciderId: "seo-1" }, "APPROVE")).toThrow(/Self-approval blocked/);
  });

  it("approval needs the APPROVE power AND exactly one gate — a second different gate is refused", () => {
    const base = { stage: "IN_REVIEW" as const, ownerId: "seo-1", submittedById: "seo-1", deciderId: "am-1", approvalId: null as string | null };
    expect(() => decideHandoff({ ...base, deciderHasApprovePower: false, approvalIdToBind: "appr-1" }, "APPROVE")).toThrow(/APPROVE power/);
    expect(() => decideHandoff({ ...base, deciderHasApprovePower: true }, "APPROVE")).toThrow(/approval gate/);
    const ok = decideHandoff({ ...base, deciderHasApprovePower: true, approvalIdToBind: "appr-1" }, "APPROVE");
    expect(ok.stage).toBe("APPROVED");
    expect(ok.approvalId).toBe("appr-1");
    expect(() => decideHandoff({ ...base, deciderHasApprovePower: true, approvalId: "appr-1", approvalIdToBind: "appr-2" }, "APPROVE")).toThrow(/One handoff, one approval gate/);
    const changes = decideHandoff({ ...base, deciderHasApprovePower: true }, "REQUEST_CHANGES");
    expect(changes.stage).toBe("CHANGES_REQUESTED");
  });

  it("a handoff must have exactly one owner and one deadline", () => {
    expect(() => assertHandoffShape({ ownerId: "", deadline: new Date() })).toThrow(/one owner/);
    expect(() => assertHandoffShape({ ownerId: "seo-1", deadline: null })).toThrow(/one deadline/);
  });
});

describe("Preview-as-member (D-15)", () => {
  it("a preview is live until expiry or explicit end", () => {
    const session = { id: "p1", adminId: "sa", targetUserId: "seo-1", expiresAt: new Date(NOW.getTime() + 15 * 60_000), endedAt: null };
    expect(isPreviewActive(session, NOW)).toBe(true);
    expect(isPreviewActive(session, new Date(NOW.getTime() + 16 * 60_000))).toBe(false);
    expect(isPreviewActive({ ...session, endedAt: NOW }, NOW)).toBe(false);
  });

  it("cannot preview as SUPER_ADMIN or AUDITOR, cannot preview yourself, max 60 minutes", () => {
    const base = { adminRole: "SUPER_ADMIN" as const, adminId: "sa", targetUserId: "seo-1", targetRole: "TEAM" as const, targetIsActive: true, now: NOW };
    const expires = assertPreviewCanStart(base);
    expect(expires.getTime() - NOW.getTime()).toBe(15 * 60_000);
    expect(() => assertPreviewCanStart({ ...base, targetRole: "SUPER_ADMIN" })).toThrow(/never be impersonated/);
    expect(() => assertPreviewCanStart({ ...base, targetRole: "AUDITOR" })).toThrow(/never be impersonated/);
    expect(() => assertPreviewCanStart({ ...base, targetUserId: "sa" })).toThrow(/yourself/);
    expect(() => assertPreviewCanStart({ ...base, targetIsActive: false })).toThrow(/suspended/);
    expect(() => assertPreviewCanStart({ ...base, minutesRequested: 61 })).toThrow(/1–60 minutes/);
    expect(() => assertPreviewCanStart({ ...base, adminRole: "ADMIN" })).toThrow(/Only Super Admin/);
  });

  it("mutations are blocked inside a preview — read-only is the point", () => {
    expect(() => assertPreviewMutationBlocked(true, "p1")).toThrow(/read-only/);
    expect(() => assertPreviewMutationBlocked(false)).not.toThrow();
  });
});

describe("Specialist dashboards (D-17)", () => {
  const tasks: DashboardTaskLike[] = [
    { id: "t1", tenantId: "tenant-a", projectId: "p1", title: "Keyword audit", briefInternal: "internal", briefVendor: null, status: "IN_PROGRESS", module: "SEO", dueDate: new Date("2026-12-08T00:00:00Z"), outOfScope: false, assigneeUserIds: ["seo-1"] },
    { id: "t2", tenantId: "tenant-a", projectId: "p1", title: "Logo rework", briefInternal: "internal", briefVendor: null, status: "TODO", module: "DESIGN", dueDate: null, outOfScope: false, assigneeUserIds: ["seo-1"] },
    { id: "t3", tenantId: "tenant-b", projectId: "p2", title: "SEO for B", briefInternal: "internal", briefVendor: null, status: "TODO", module: "SEO", dueDate: null, outOfScope: false, assigneeUserIds: ["seo-1"] },
    { id: "t4", tenantId: "tenant-a", projectId: "p1", title: "SEO for someone else", briefInternal: "internal", briefVendor: null, status: "TODO", module: "SEO", dueDate: null, outOfScope: false, assigneeUserIds: ["seo-2"] },
    { id: "t5", tenantId: "tenant-a", projectId: "p1", title: "Unmoduled task", briefInternal: "internal", briefVendor: null, status: "TODO", module: null, dueDate: null, outOfScope: false, assigneeUserIds: ["seo-1"] },
  ];

  it("cross-specialist leak blocked: an SEO member never sees DESIGN tasks", () => {
    const dash = filterSpecialistDashboard(tasks, { memberId: "seo-1", specialistType: "SEO", accessibleTenantIds: ["tenant-a", "tenant-b"], now: NOW });
    expect(dash.tasks.map((t) => t.id)).toEqual(["t1", "t3"]);
  });

  it("cross-client leak blocked: a tenant outside the member's scope never appears", () => {
    const dash = filterSpecialistDashboard(tasks, { memberId: "seo-1", specialistType: "SEO", accessibleTenantIds: ["tenant-a"], now: NOW });
    expect(dash.tasks.map((t) => t.id)).toEqual(["t1"]);
  });

  it("a revoked/suspended member sees nothing: empty scope = empty dashboard", () => {
    const dash = filterSpecialistDashboard(tasks, { memberId: "seo-1", specialistType: "SEO", accessibleTenantIds: [], now: NOW });
    expect(dash.tasks).toEqual([]);
    expect(dash.counts.total).toBe(0);
  });

  it("an unmoduled task appears in NO specialist dashboard", () => {
    expect(toSpecialistTaskView(tasks[4])).toBeNull();
    for (const type of ["SEO", "DESIGNER", "SHOOT", "CONTENT", "ADS", "WEBSITE", "BRANDING"] as const) {
      const dash = filterSpecialistDashboard(tasks, { memberId: "seo-1", specialistType: type, accessibleTenantIds: ["tenant-a"], now: NOW });
      expect(dash.tasks.map((t) => t.id)).not.toContain("t5");
    }
  });

  it("finance never appears in a specialist view — the projection is an allowlist", () => {
    const dash = filterSpecialistDashboard(tasks, { memberId: "seo-1", specialistType: "SEO", accessibleTenantIds: ["tenant-a"], now: NOW });
    const text = JSON.stringify(dash);
    expect(text).not.toMatch(/invoice|payment|razorpay|paise|₹|revenue|gst/i);
    expect(Object.keys(dash.tasks[0]).sort()).toEqual(
      ["briefInternal", "dueDate", "id", "module", "outOfScope", "projectId", "status", "tenantId", "title"].sort(),
    );
  });

  it("overdue and in-review counts are computed from the filtered set only", () => {
    const overdueTask: DashboardTaskLike = { ...tasks[0], id: "t0", dueDate: new Date("2026-12-01T00:00:00Z"), status: "IN_REVIEW" };
    const dash = filterSpecialistDashboard([overdueTask, tasks[0]], { memberId: "seo-1", specialistType: "SEO", accessibleTenantIds: ["tenant-a"], now: NOW });
    expect(dash.counts).toEqual({ total: 2, overdue: 1, inReview: 1, done: 0 });
  });
});
