// R26 Team A one-truth completion — fake delegates only: NO real DB,
// NO live Keycloak. Proves the remaining domain entities serve DB
// truth for real DB-UUID actors, duplicate writes fail closed
// NOT_CONNECTED, authz negative matrix (role x contact x grant x
// break-glass), and restart persistence (new service, same store).
import { CanonicalDomainService, type CanonicalActor } from "../src/domain/canonical-domain.service";
import { decideAuthz } from "../src/domain/authz";
import { DomainController } from "../src/domain/domain.controller";
import { WorkflowRepository, type TxRunner } from "../src/domain/db-workflow-repository";
import { tenantContextStorage } from "../src/tenancy/tenant-context";

type Row = Record<string, unknown>;
function match(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, cond]) => {
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(row[k]);
      if ("not" in c) return row[k] !== c.not;
      return false;
    }
    return row[k] === cond;
  });
}
class FakeDb {
  tables = new Map<string, Row[]>(); private n = 0;
  rows(t: string): Row[] { if (!this.tables.has(t)) this.tables.set(t, []); return this.tables.get(t)!; }
  seed(t: string, row: Row): void {
    this.rows(t).push({ version: 1, createdAt: new Date("2026-12-09T00:00:00Z"),
      updatedAt: new Date("2026-12-09T00:00:00Z"), ...row });
  }
  delegate(t: string) {
    return {
      create: async ({ data }: { data: Row }) => {
        const row = { id: `${t}-${++this.n}`, version: 1,
          createdAt: new Date(), updatedAt: new Date(), ...data };
        this.rows(t).push(row); return { ...row };
      },
      createMany: async ({ data }: { data: Row[] }) => {
        for (const d of data) this.rows(t).push({ version: 1, createdAt: new Date(), ...d });
        return { count: data.length };
      },
      findFirst: async ({ where }: { where?: Row } = {}) =>
        this.rows(t).find((r) => match(r, where)) ?? null,
      findMany: async ({ where, take }: { where?: Row; take?: number } = {}) =>
        this.rows(t).filter((r) => match(r, where)).slice(0, take ?? 999),
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of this.rows(t)) if (match(row, where)) {
          for (const [k, v] of Object.entries(data)) {
            row[k] = v !== null && typeof v === "object" && "increment" in (v as Row)
              ? (row[k] as number) + ((v as Row).increment as number) : v;
          }
          count += 1;
        }
        return { count };
      },
      deleteMany: async ({ where }: { where?: Row } = {}) => {
        const before = this.rows(t).length;
        this.tables.set(t, this.rows(t).filter((r) => !match(r, where)));
        return { count: before - this.rows(t).length };
      },
      count: async ({ where }: { where?: Row } = {}) =>
        this.rows(t).filter((r) => match(r, where)).length,
    };
  }
  tx(): never {
    const names = ["tenant", "retainer", "ticket", "ticketMessage", "auditLog",
      "outboxEvent", "clientContact", "businessUnit", "taxProfile", "contract",
      "clientAssignment", "assignmentEvent", "user", "capacityProfile",
      "powerGrant", "project", "task", "taskAssignee", "lead", "approval",
      "approvalVersion", "report", "reportSection", "reportSectionFigure", "file", "setting"];
    return Object.fromEntries(names.map((t) => [t, this.delegate(t)])) as never;
  }
  runner(): TxRunner {
    return {
      scoped: async (_t, fn) => fn(this.tx()),
      agency: async (fn) => fn(this.tx()),
      system: async (fn) => fn(this.tx()),
    };
  }
}

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SA = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const AM = "33333333-3333-4333-8333-333333333333";
const TEAM = "44444444-4444-4444-8444-444444444444";
const TEAM2 = "55555555-5555-4555-8555-555555555555";
const sa: CanonicalActor = { id: SA, role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const admin: CanonicalActor = { id: ADMIN, role: "ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };
const am: CanonicalActor = { id: AM, role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: [A], assignedTenantIds: [A], isActive: true };
const team: CanonicalActor = { id: TEAM, role: "TEAM", tenantId: null, accessibleTenantIds: [A], assignedTenantIds: [A], isActive: true };
const clientOwner: CanonicalActor = { id: "client-uuid", role: "CLIENT", tenantId: A, accessibleTenantIds: [A], contactType: "OWNER", isActive: true };
const clientStaff: CanonicalActor = { ...clientOwner, id: "staff-uuid", contactType: "STAFF" };
const clientViewer: CanonicalActor = { ...clientOwner, id: "viewer-uuid", contactType: "VIEWER" };
const NOW = () => new Date("2026-12-09T10:00:00Z");

function seeded(): { db: FakeDb; svc: CanonicalDomainService } {
  const db = new FakeDb();
  db.seed("tenant", { id: A, brandName: "Alpha", legalName: "Alpha", status: "ACTIVE", currency: "INR", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "NONE" });
  db.seed("tenant", { id: B, brandName: "Beta", legalName: "Beta", status: "ACTIVE", currency: "INR", relationshipKind: "UNKNOWN", evidenceKind: "NONE" });
  const user = (id: string, role: string, extra: Row = {}) => db.seed("user", {
    id, displayName: role, role, tenantId: null, contactType: null,
    specialistType: null, isActive: true, keycloakId: `kc-${id}`, email: `${id}@x.test`, ...extra,
  });
  user(SA, "SUPER_ADMIN"); user(ADMIN, "ADMIN"); user(AM, "ACCOUNT_MANAGER");
  user(TEAM, "TEAM", { specialistType: "DESIGNER" }); user(TEAM2, "TEAM", { specialistType: "CONTENT" });
  db.seed("capacityProfile", { id: "cap-team", userId: TEAM, capacityHoursPerWeek: 10, skills: [] });
  db.seed("clientAssignment", { id: "asg-am-a", userId: AM, tenantId: A, kind: "ACCOUNT_MANAGER", unassignedAt: null, assignedById: SA, reason: "seed" });
  db.seed("clientAssignment", { id: "asg-team-a", userId: TEAM, tenantId: A, kind: "TEAM", unassignedAt: null, assignedById: SA, reason: "seed" });
  db.seed("powerGrant", { id: "pg-1", userId: TEAM, module: "PROJECTS", action: "EDIT", tenantId: A, grantedById: SA, reason: "seed", expiresAt: null, revokedAt: null, grantedAt: new Date() });
  db.seed("file", { id: "file-a", tenantId: A, displayName: "creative.png", mimeType: "image/png", sizeBytes: 10, s3Key: "k", sharedWithVendor: false });
  const svc = new CanonicalDomainService(new WorkflowRepository(db.runner()), NOW);
  return { db, svc };
}

describe("authz negative matrix: role x contact x grant x break-glass", () => {
  const grant = [{ module: "PROJECTS", action: "EDIT", tenantId: A, expiresAt: null, revokedAt: null }];
  it("money: grant never widens; break-glass tenant never confers money", () => {
    expect(decideAuthz({ ...team, powerGrants: [{ module: "FINANCE", action: "FINANCE_VIEW", tenantId: A }] }, "money:read", A).allow).toBe(false);
    expect(decideAuthz(admin, "money:read", A).allow).toBe(false);
    expect(decideAuthz(clientStaff, "money:read", A).allow).toBe(false);
    expect(decideAuthz(clientViewer, "money:read", A).allow).toBe(false);
    expect(decideAuthz(clientOwner, "money:read", A).allow).toBe(true);
    // AM assigned A, break-glass-conferred B (accessible but not assigned)
    const bgAm = { ...am, accessibleTenantIds: [A, B], assignedTenantIds: [A] };
    expect(decideAuthz(bgAm, "client:read", B).allow).toBe(false); // R40-E2 assigned-only
    expect(decideAuthz(bgAm, "money:read", B).allow).toBe(false); // money not conferred
    expect(decideAuthz(bgAm, "report:staff", B).allow).toBe(false);
    expect(decideAuthz(am, "money:read", A).allow).toBe(true);
  });
  it("task:assign / approval:decide / report:publish / settings grant law", () => {
    expect(decideAuthz(team, "task:assign", A).allow).toBe(false);
    expect(decideAuthz({ ...team, powerGrants: grant }, "task:assign", A).allow).toBe(true);
    // grant inside scope only: same grant, other tenant = opaque deny
    expect(decideAuthz({ ...team, powerGrants: grant }, "task:assign", B).allow).toBe(false);
    expect(decideAuthz({ ...team, powerGrants: [{ ...grant[0], revokedAt: new Date() }] }, "task:assign", A).allow).toBe(false);
    expect(decideAuthz(clientStaff, "approval:decide", A).allow).toBe(false);
    expect(decideAuthz(clientOwner, "approval:decide", A).allow).toBe(true);
    expect(decideAuthz(team, "report:publish", A).allow).toBe(false);
    expect(decideAuthz({ ...team, powerGrants: [{ module: "REPORTS", action: "PUBLISH", tenantId: A }] }, "report:publish", A).allow).toBe(true);
    expect(decideAuthz({ ...admin, powerGrants: grant }, "settings:write").allow).toBe(false);
    expect(decideAuthz(team, "lead:staff").allow).toBe(false);
    expect(decideAuthz(clientOwner, "user:list").allow).toBe(false);
    expect(decideAuthz(admin, "audit:read").allow).toBe(false);
  });
});

describe("canonical entities on DB rows", () => {
  it("users scoped; capacity null when no profile; create/grant writes NOT_CONNECTED", async () => {
    const { svc } = seeded();
    expect((await svc.listUsers(sa)).length).toBe(5);
    expect((await svc.listUsers(team)).map((u) => u.id)).toEqual([TEAM]);
    const amList = await svc.listUsers(am);
    expect(amList.map((u) => u.id).sort()).toEqual([AM, TEAM].sort());
    expect(amList.find((u) => u.id === AM)?.capacityHoursPerWeek).toBeNull();
    await expect(svc.listUsers(clientOwner)).rejects.toMatchObject({ code: "forbidden" });
    await expect(svc.createUser(sa)).rejects.toMatchObject({ code: "unavailable", reason: "NOT_CONNECTED" });
    await expect(svc.grantPermission(sa)).rejects.toMatchObject({ reason: "NOT_CONNECTED" });
    await expect(svc.revokeGrant(sa)).rejects.toMatchObject({ reason: "NOT_CONNECTED" });
    const grants = await svc.listGrants(team);
    expect(grants).toMatchObject([{ permission: "task:assign", clientId: A, expiresAt: null }]);
    await expect(svc.listGrants(team, AM)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("assignment: kind validated, idempotent, AM scope follows DB row", async () => {
    const { db, svc } = seeded();
    await expect(svc.assignUserToClient(sa, { userId: TEAM, clientId: B, kind: "AM" }))
      .rejects.toMatchObject({ code: "validation" });
    const first = await svc.assignUserToClient(admin, { userId: TEAM2, clientId: B, kind: "TEAM" });
    const again = await svc.assignUserToClient(admin, { userId: TEAM2, clientId: B, kind: "TEAM" });
    expect(again.id).toBe(first.id);
    expect(db.rows("clientAssignment").filter((r) => r.userId === TEAM2)).toHaveLength(1);
    await expect(svc.assignUserToClient(am, { userId: TEAM2, clientId: A, kind: "TEAM" }))
      .rejects.toMatchObject({ code: "forbidden" });
  });
  it("leads delegate to canonical lifecycle; money SA-only; fields honest", async () => {
    const { svc } = seeded();
    await expect(svc.createLead(am, { name: "Lead", company: "Co" }))
      .rejects.toMatchObject({ code: "validation", reason: "LEAD_FIELDS" });
    const lead = await svc.createLead(am, { name: "Lead", source: "referral", niche: "GYM_FITNESS" });
    expect(lead).toMatchObject({ name: "Lead", status: "NEW", ownerId: AM });
    expect(lead).not.toHaveProperty("company");
    expect((await svc.listLeads(am)).map((l) => l.id)).toEqual([lead.id]);
    await expect(svc.listLeads(team)).rejects.toMatchObject({ code: "forbidden" });
    const moved = await svc.transitionLead(am, lead.id, "CONTACTED");
    expect(moved.status).toBe("CONTACTED");
  });
  it("projects/tasks: DB rows, idempotent create, team isolation, capacity, dependencies refused", async () => {
    const { db, svc } = seeded();
    const project = await svc.createProject(am, { clientId: A, title: "Launch", idempotencyKey: "p1" });
    const replay = await svc.createProject(am, { clientId: A, title: "Launch", idempotencyKey: "p1" });
    expect(replay.id).toBe(project.id);
    expect(db.rows("project")).toHaveLength(1);
    await expect(svc.createProject(team, { clientId: A, title: "Nope" }))
      .rejects.toMatchObject({ code: "forbidden" });
    const task = await svc.createTask(am, {
      projectId: project.id, title: "Design post", brief: "Design the launch post creative",
      priority: "HIGH", module: "DESIGN", assigneeId: TEAM, estimateHours: 4,
    });
    expect(task).toMatchObject({ clientId: A, assigneeId: TEAM, status: "TODO" });
    expect((await svc.listTasks(team)).map((t) => t.id)).toEqual([task.id]);
    expect(await svc.listTasks(clientOwner)).toEqual([]);
    await expect(svc.createTask(am, {
      projectId: project.id, title: "Big", brief: "A very large design task here",
      priority: "LOW", module: "DESIGN", assigneeId: TEAM, estimateHours: 8,
    })).rejects.toMatchObject({ reason: "CAPACITY_EXCEEDED" });
    await expect(svc.createTask(am, {
      projectId: project.id, title: "Dep", brief: "Task with a dependency listed",
      priority: "LOW", module: "DESIGN", dependsOnTaskIds: [task.id],
    })).rejects.toMatchObject({ reason: "NOT_CONNECTED" });
    const moved = await svc.transitionTask(team, task.id, "IN_PROGRESS");
    expect(moved.status).toBe("IN_PROGRESS");
    const workload = await svc.getWorkload(team, TEAM);
    expect(workload).toMatchObject({ capacityHoursPerWeek: 10, allocatedOpenHours: 4, remainingHours: 6 });
    // restart persistence: new service instance over same store
    const restarted = new CanonicalDomainService(new WorkflowRepository(db.runner()), NOW);
    expect((await restarted.listProjects(am)).map((p) => p.id)).toEqual([project.id]);
    expect((await restarted.getTask(am, task.id)).status).toBe("IN_PROGRESS");
  });
  it("approvals/reports delegate; bare create/submit refused, decide binds version", async () => {
    const { svc } = seeded();
    await expect(svc.createApproval(team, {
      clientId: A, subjectType: "creative", subjectId: "x", title: "Post",
    })).rejects.toMatchObject({ reason: "APPROVAL_FIELDS" });
    const approval = await svc.createApproval(team, {
      clientId: A, subjectType: "creative", subjectId: "x", title: "Post",
      fileId: "file-a", fileVersion: 1, assignedApproverId: AM,
      artefactSha256: "a".repeat(64),
    });
    expect(approval).toMatchObject({ status: "PENDING", makerId: TEAM, version: 1 });
    await expect(svc.decideApproval(team, approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    })).rejects.toBeDefined(); // maker cannot decide own
    const decided = await svc.decideApproval(am, approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    });
    expect(decided.status).toBe("APPROVED");
    await expect(svc.createReport(am, { clientId: A, title: "Monthly" }))
      .rejects.toMatchObject({ reason: "REPORT_FIELDS" });
    expect(await svc.listReports(admin)).toEqual([]); // Admin: no reports surface
  });
  it("files/agreements/settings/audit honesty", async () => {
    const { svc } = seeded();
    const files = await svc.listFiles(am);
    expect(files).toMatchObject([{ id: "file-a", visibility: "UNKNOWN_SETUP_PENDING" }]);
    await expect(svc.listFiles(clientOwner)).rejects.toMatchObject({ reason: "NOT_CONNECTED" });
    await expect(svc.createFile(am)).rejects.toMatchObject({ reason: "NOT_CONNECTED" });
    await expect(svc.createAgreement(am, { clientId: A, title: "Retainer" }))
      .rejects.toMatchObject({ reason: "AGREEMENT_FIELDS" });
    const agreement = await svc.createAgreement(am, {
      clientId: A, title: "Retainer", startDate: "2026-12-01", endDate: "2027-12-01",
    });
    expect(agreement.status).toBe("DRAFT");
    await expect(svc.transitionAgreement(am, agreement.id, "SIGNED"))
      .rejects.toMatchObject({ reason: "NOT_CONNECTED" });
    await expect(svc.updateSetting(admin, { key: "agency.name", value: "X" }))
      .rejects.toMatchObject({ code: "forbidden" });
    const setting = await svc.updateSetting(sa, { key: "agency.name", value: "Mad Hunt Media" });
    expect(setting.value).toBe("Mad Hunt Media");
    expect((await svc.getSettings(am)).map((s) => s.key)).toEqual(["agency.name"]);
    expect((await svc.listAudit(sa)).length).toBeGreaterThan(0);
    await expect(svc.listAudit(admin)).rejects.toMatchObject({ code: "forbidden" });
  });
  it("controller without canonical provider fails closed 503, never seed", async () => {
    const ctl = new DomainController(undefined, undefined);
    const ctx = { userId: SA, keycloakId: "k", role: "SUPER_ADMIN" as const,
      tenantId: null, accessibleTenantIds: null, isActive: true, contactType: null };
    await expect(tenantContextStorage.run(ctx as never, () => ctl.listUsers()))
      .rejects.toMatchObject({ status: 503 });
    await expect(tenantContextStorage.run(ctx as never, () => ctl.listProjects()))
      .rejects.toMatchObject({ status: 503 });
  });
});
