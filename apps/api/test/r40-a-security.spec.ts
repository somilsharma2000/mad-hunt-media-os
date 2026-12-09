// R40 Team A — R39-E1/E2/E3 rulings, fake/stub only, no live DB.
// E1 exact-tenant grant law; E2 break-glass = scoped work only
// (task/project/ticket/thread/craft), client/file/agreement/
// approval/report reads assigned-only; E3 lead owner-scope + money
// redaction, settings non-SA allowlist.
import { decideAuthz, hasExactTenantPowerGrant, type CanonicalActor } from "../src/domain/authz";
import { CanonicalDomainService } from "../src/domain/canonical-domain.service";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import { inCraftScope } from "../src/craft/craft-authz";

const A = "tenant-a"; const B = "tenant-b";
const amBg: CanonicalActor = { // assigned A, break-glass B
  id: "am1", role: "ACCOUNT_MANAGER", tenantId: null,
  accessibleTenantIds: [A, B], assignedTenantIds: [A], isActive: true,
};
const teamBg: CanonicalActor = {
  id: "team1", role: "TEAM", tenantId: null,
  accessibleTenantIds: [A, B], assignedTenantIds: [A], isActive: true,
};
const grant = (module: string, action: string, tenantId: string | null) =>
  [{ module, action, tenantId, expiresAt: null, revokedAt: null }];

describe("R40-A E1 exact-tenant grant law", () => {
  it("null-tenant APPROVALS/APPROVE never decides; exact-tenant + assigned does", () => {
    const nullGrant = { ...teamBg, powerGrants: grant("APPROVALS", "APPROVE", null) };
    expect(decideAuthz(nullGrant, "approval:decide", A).allow).toBe(false);
    const exact = { ...teamBg, powerGrants: grant("APPROVALS", "APPROVE", A) };
    expect(decideAuthz(exact, "approval:decide", A).allow).toBe(true);
    const exactB = { ...teamBg, powerGrants: grant("APPROVALS", "APPROVE", B) };
    expect(decideAuthz(exactB, "approval:decide", B).allow).toBe(false); // not assigned
    expect(hasExactTenantPowerGrant(nullGrant, "APPROVALS", "APPROVE", A)).toBe(false);
  });
  it("report:publish same law (null denied, exact+assigned allowed)", () => {
    expect(decideAuthz({ ...teamBg, powerGrants: grant("REPORTS", "PUBLISH", null) },
      "report:publish", A).allow).toBe(false);
    expect(decideAuthz({ ...teamBg, powerGrants: grant("REPORTS", "PUBLISH", A) },
      "report:publish", A).allow).toBe(true);
  });
  it("workflow decideApproval applies the law before any DB read", async () => {
    const svc = new DbContentWorkflowService({} as never);
    const dto = { decision: "APPROVED" as const, expectedVersion: 1, expectedRevision: 1 };
    await expect(svc.decideApproval(
      { ...teamBg, role: "TEAM" as never, powerGrants: grant("APPROVALS", "APPROVE", null) },
      A, "ap1", dto)).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.decideApproval(
      { ...amBg, role: "ACCOUNT_MANAGER" as never }, B, "ap1", dto))
      .rejects.toMatchObject({ code: "not_found" }); // break-glass
  });
});

describe("R40-A E2 break-glass scoped-work allowlist", () => {
  it("assigned-only reads denied on break-glass tenant, allowed assigned", () => {
    for (const action of ["client:read", "file:read", "agreement:read",
      "approval:read", "report:read"] as const) {
      expect(decideAuthz(amBg, action, B).allow).toBe(false);
      expect(decideAuthz(teamBg, action, B).allow).toBe(false);
      expect(decideAuthz(amBg, action, A).allow).toBe(true);
    }
    expect(decideAuthz(teamBg, "file:read", A).allow).toBe(true);
    expect(decideAuthz(teamBg, "approval:read", A).allow).toBe(true);
    expect(decideAuthz(teamBg, "report:read", A).allow).toBe(true);
    // absent assigned list fails closed
    const noAssigned = { ...amBg, assignedTenantIds: undefined };
    expect(decideAuthz(noAssigned, "client:read", A).allow).toBe(false);
    expect(decideAuthz(noAssigned, "file:read", A).allow).toBe(false);
  });
  it("scoped work kept: task/project/ticket/thread-gate/craft on break-glass tenant", () => {
    for (const action of ["task:read", "task:write", "project:read",
      "ticket:read", "ticket:create", "ticket:message", "tenant:read"] as const)
      expect(decideAuthz(amBg, action, B).allow).toBe(true);
    expect(decideAuthz(amBg, "project:write", B).allow).toBe(true);
    expect(inCraftScope(amBg, B)).toBe(true);
    expect(inCraftScope(teamBg, B)).toBe(true);
  });
  it("canonical listClients/listApprovals enumerate assigned only", async () => {
    const tenant = (id: string) => ({ id, brandName: id, status: "ACTIVE",
      currency: "INR", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "NONE" });
    const repo = {
      runner: { scoped: async (_t: string, fn: (tx: unknown) => unknown) => fn({}),
        agency: async (fn: (tx: unknown) => unknown) => fn({}) },
      findTenant: async (_tx: unknown, id: string) => tenant(id),
      listApprovalsForTenant: async (_tx: unknown, id: string) => [{ id: `ap-${id}`,
        tenantId: id, status: "PENDING", requestedById: "x", assignedApproverId: "y",
        fileId: "f", fileVersion: 1, subjectType: null, subjectId: null,
        title: "t", version: 1, decidedById: null, decidedAt: null, comment: null,
        createdAt: new Date(), dueAt: null }],
      listApprovalVersions: async () => [],
    };
    const svc = new CanonicalDomainService(repo as never);
    expect((await svc.listClients(amBg)).map((c) => c.id)).toEqual([A]);
    expect((await svc.listApprovals(amBg)).map((a) => a.clientId)).toEqual([A]);
    await expect(svc.getClient(amBg, B)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("R40-A E3 lead/settings scope", () => {
  it("settings: non-SA sees allowlist only, SA sees all", async () => {
    const rows = [
      { key: "agency.name", value: "Mad Hunt Media", updatedById: "sa", updatedAt: new Date() },
      { key: "integrations.secret", value: "shh", updatedById: "sa", updatedAt: new Date() },
    ];
    const repo = { runner: { agency: async (fn: (tx: unknown) => unknown) => fn({}) },
      listAgencySettings: async () => rows };
    const svc = new CanonicalDomainService(repo as never);
    expect((await svc.getSettings(amBg)).map((s) => s.key)).toEqual(["agency.name"]);
    const admin = { ...amBg, id: "ad1", role: "ADMIN", accessibleTenantIds: null };
    expect((await svc.getSettings(admin)).map((s) => s.key)).toEqual(["agency.name"]);
    const sa = { ...amBg, id: "sa1", role: "SUPER_ADMIN", accessibleTenantIds: null };
    expect((await svc.getSettings(sa)).map((s) => s.key))
      .toEqual(["agency.name", "integrations.secret"]);
    expect(decideAuthz(teamBg, "settings:read").allow).toBe(false);
  });
  it("leads: AM owner-filter passed to repo; money redacted non-SA", async () => {
    const seen: unknown[] = [];
    const lead = { id: "l1", ownerId: "am1", contactName: "Lead",
      contactEmail: "l@x.test", estimatedValuePaise: 500000, stage: "LEAD" };
    const repo = { runner: { scoped: async (_t: unknown, fn: (tx: unknown) => unknown) => fn({}) },
      listLeads: async (_tx: unknown, ownerId?: string) => { seen.push(ownerId); return [lead]; } };
    const svc = new DbLifecycleFinanceService(repo as never);
    const mine = await svc.listLeads({ ...amBg, role: "ACCOUNT_MANAGER" as never });
    expect(seen).toEqual(["am1"]); // own pipeline only, no cross-AM PII
    expect(mine[0].estimatedValuePaise).toBeNull();
    const saRows = await svc.listLeads({ id: "sa1", role: "SUPER_ADMIN" as never,
      tenantId: null, accessibleTenantIds: null });
    expect(seen[1]).toBeUndefined();
    expect(saRows[0].estimatedValuePaise).toBe(500000);
    expect(decideAuthz(teamBg, "lead:staff").allow).toBe(false);
  });
});
