// R39 Team C security/data-mix — fake/stub only, NO real DB/Keycloak.
// Break-glass (merged accessible, not assigned) must confer scoped
// work only: never contracts, grant-riding task assignment, file
// enumeration, money, report publish, or approval decisions.
// Cross-client task assignees are refused before any write.
import { decideAuthz, type CanonicalActor } from "../src/domain/authz";
import { CanonicalDomainService } from "../src/domain/canonical-domain.service";

const A = "tenant-a"; const B = "tenant-b";
const amBg: CanonicalActor = { // assigned A, break-glass B
  id: "am1", role: "ACCOUNT_MANAGER", tenantId: null,
  accessibleTenantIds: [A, B], assignedTenantIds: [A], isActive: true,
};
const teamBg: CanonicalActor = {
  id: "team1", role: "TEAM", tenantId: null,
  accessibleTenantIds: [A, B], assignedTenantIds: [A], isActive: true,
  powerGrants: [{ module: "PROJECTS", action: "EDIT", tenantId: null, expiresAt: null, revokedAt: null }],
};
const clientB: CanonicalActor = {
  id: "c1", role: "CLIENT", tenantId: B, accessibleTenantIds: [B],
  contactType: "OWNER", isActive: true,
};

describe("R39-C break-glass siblings of F-E1", () => {
  it("contracts: break-glass AM/Team cannot read or write agreements; assigned can", () => {
    expect(decideAuthz(amBg, "agreement:read", B).allow).toBe(false);
    expect(decideAuthz(amBg, "agreement:write", B).allow).toBe(false);
    expect(decideAuthz(teamBg, "agreement:read", B).allow).toBe(false);
    expect(decideAuthz(amBg, "agreement:read", A).allow).toBe(true);
    expect(decideAuthz(amBg, "agreement:write", A).allow).toBe(true);
    expect(decideAuthz(clientB, "agreement:read", B).allow).toBe(true);
    expect(decideAuthz(clientB, "agreement:read", A).allow).toBe(false);
    expect(decideAuthz(clientB, "agreement:write", B).allow).toBe(false);
    // absent assigned list fails closed for staff agreement access
    const noAssigned = { ...amBg, assignedTenantIds: undefined };
    expect(decideAuthz(noAssigned, "agreement:read", A).allow).toBe(false);
    expect(decideAuthz(noAssigned, "agreement:write", A).allow).toBe(false);
  });
  it("task:assign: null-tenant grant covers assigned tenants only, not break-glass", () => {
    expect(decideAuthz(teamBg, "task:assign", A).allow).toBe(true);
    expect(decideAuthz(teamBg, "task:assign", B).allow).toBe(false);
    const tenantGrant = { ...teamBg, powerGrants: [{ module: "PROJECTS", action: "EDIT", tenantId: B, expiresAt: null, revokedAt: null }] };
    expect(decideAuthz(tenantGrant, "task:assign", B).allow).toBe(false); // still not assigned
  });
  it("F-E1/F-E2 regressions stay closed", () => {
    expect(decideAuthz(amBg, "money:read", B).allow).toBe(false);
    expect(decideAuthz(amBg, "approval:decide", B).allow).toBe(false);
    expect(decideAuthz(amBg, "report:publish", B).allow).toBe(false);
    expect(decideAuthz(amBg, "onboarding:staff", B).allow).toBe(false);
    expect(decideAuthz(amBg, "client:read", B).allow).toBe(false); // R40-E2 assigned-only
  });
});

describe("R39-C canonical enumeration + assignee", () => {
  const fileRow = (tenantId: string) => ({
    id: `file-${tenantId}`, tenantId, displayName: "x.png",
    mimeType: "image/png", sizeBytes: 1,
  });
  it("listFiles enumerates assigned tenants only for break-glass AM", async () => {
    const repo = {
      runner: { scoped: async (_t: string, fn: (tx: unknown) => unknown) => fn({}),
        agency: async (fn: (tx: unknown) => unknown) => fn({}) },
      listFilesForTenant: async (_tx: unknown, id: string) => [fileRow(id)],
      listAllFiles: async () => [fileRow(A), fileRow(B)],
    };
    const svc = new CanonicalDomainService(repo as never);
    expect((await svc.listFiles(amBg)).map((f) => f.clientId)).toEqual([A]);
    const noAssigned = { ...amBg, assignedTenantIds: undefined };
    expect(await svc.listFiles(noAssigned)).toEqual([]);
  });
  it("createTask refuses an assignee not assigned to the task's client", async () => {
    const repo = {
      runner: { scoped: async (_t: string, fn: (tx: unknown) => unknown) => fn({}),
        agency: async (fn: (tx: unknown) => unknown) => fn({}) },
      findProject: async (_tx: unknown, tenantId: string) =>
        tenantId === A ? { id: "p1", tenantId: A } : null,
      findTenant: async () => ({ id: A, status: "ACTIVE" }),
      findUserById: async () => ({ id: "team9", role: "TEAM", isActive: true, specialistType: null }),
      findLiveAssignment: async () => false,
    };
    const svc = new CanonicalDomainService(repo as never);
    await expect(svc.createTask(amBg, {
      projectId: "p1", title: "t", brief: "done when shipped and reviewed",
      priority: "MEDIUM", module: "DESIGN", assigneeId: "team9",
    })).rejects.toMatchObject({ reason: "ASSIGNEE_NOT_ON_CLIENT" });
  });
});
