// R27-A vertical slice — fake delegates only: NO real DB, NO live
// Keycloak (production remains BLOCK). Proves the persisted slice
// client -> project -> task -> submit -> client approval of the EXACT
// version (version lock, maker != approver, client OWNER/APPROVER)
// -> ticket from approval/task, plus approval-create idempotency and
// cross-tenant artefact/subject refusal.
import { CanonicalDomainService, type CanonicalActor } from "../src/domain/canonical-domain.service";
import { WorkflowRepository, type TxRunner } from "../src/domain/db-workflow-repository";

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
function sorted(rows: Row[], orderBy?: Row): Row[] {
  if (!orderBy) return rows;
  const [[field, dir]] = Object.entries(orderBy);
  return [...rows].sort((a, b) => {
    const av = a[field] as number, bv = b[field] as number;
    return dir === "desc" ? bv - av : av - bv;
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
      findFirst: async ({ where, orderBy }: { where?: Row; orderBy?: Row } = {}) =>
        sorted(this.rows(t).filter((r) => match(r, where)), orderBy)[0] ?? null,
      findMany: async ({ where, take, orderBy }: { where?: Row; take?: number; orderBy?: Row } = {}) =>
        sorted(this.rows(t).filter((r) => match(r, where)), orderBy).slice(0, take ?? 999),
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

const SA = "11111111-1111-4111-8111-111111111111";
const AM = "33333333-3333-4333-8333-333333333333";
const TEAM = "44444444-4444-4444-8444-444444444444";
const OWNER = "66666666-6666-4666-8666-666666666666";
const STAFF = "77777777-7777-4777-8777-777777777777";
const SHA1 = "a".repeat(64);
const SHA2 = "b".repeat(64);
const NOW = () => new Date("2026-12-09T10:00:00Z");
const sa: CanonicalActor = { id: SA, role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null, isActive: true };

describe("R27-A persisted vertical slice", () => {
  it("client -> task -> submit -> exact-version client approval -> ticket", async () => {
    const db = new FakeDb();
    const user = (id: string, role: string, extra: Row = {}) => db.seed("user", {
      id, displayName: role, role, tenantId: null, contactType: null,
      specialistType: null, isActive: true, keycloakId: `kc-${id}`,
      email: `${id}@x.test`, ...extra,
    });
    user(SA, "SUPER_ADMIN"); user(AM, "ACCOUNT_MANAGER");
    user(TEAM, "TEAM", { specialistType: "DESIGNER" });
    const svc = new CanonicalDomainService(new WorkflowRepository(db.runner()), NOW);

    // client -> project -> task
    const client = await svc.createClient(sa, { name: "Slice Client", idempotencyKey: "c1" });
    expect(client.status).toBe("SETUP_PENDING");
    const am: CanonicalActor = { id: AM, role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: [client.id], assignedTenantIds: [client.id], isActive: true };
    const team: CanonicalActor = { id: TEAM, role: "TEAM", tenantId: null, accessibleTenantIds: [client.id], assignedTenantIds: [client.id], isActive: true };
    const owner: CanonicalActor = { id: OWNER, role: "CLIENT", tenantId: client.id, accessibleTenantIds: [client.id], contactType: "OWNER", isActive: true };
    const staff: CanonicalActor = { ...owner, id: STAFF, contactType: "STAFF" };
    // R39-C: live assignment rows back the actor scope lists (guard
    // derives them from these rows); task assignee must be on-client.
    db.seed("clientAssignment", { id: "asg-am", userId: AM, tenantId: client.id, kind: "ACCOUNT_MANAGER", unassignedAt: null, assignedById: SA, reason: "seed" });
    db.seed("clientAssignment", { id: "asg-team", userId: TEAM, tenantId: client.id, kind: "TEAM", unassignedAt: null, assignedById: SA, reason: "seed" });
    const project = await svc.createProject(am, { clientId: client.id, title: "Launch", idempotencyKey: "p1" });
    const task = await svc.createTask(am, {
      projectId: project.id, title: "Design post",
      brief: "Design the launch post creative", priority: "HIGH",
      module: "DESIGN", assigneeId: TEAM, estimateHours: 2, idempotencyKey: "t1",
    });
    await svc.transitionTask(team, task.id, "IN_PROGRESS");
    const submitted = await svc.transitionTask(team, task.id, "IN_REVIEW");
    expect(submitted.status).toBe("IN_REVIEW");

    // artefact file inside the tenant; fileVersion 7 deliberately
    // differs from the approval version sequence (v1, v2, ...).
    db.seed("file", { id: "file-1", tenantId: client.id, displayName: "post.png", mimeType: "image/png", sizeBytes: 10, s3Key: "k", sharedWithVendor: false });
    db.seed("file", { id: "file-other", tenantId: "other-tenant", displayName: "x.png", mimeType: "image/png", sizeBytes: 10, s3Key: "k2", sharedWithVendor: false });

    // cross-tenant file / invented task subject refused, nothing created
    await expect(svc.createApproval(team, {
      clientId: client.id, subjectType: "task", subjectId: task.id, title: "Post",
      fileId: "file-other", fileVersion: 7, assignedApproverId: OWNER,
      artefactSha256: SHA1, idempotencyKey: "bad-1",
    })).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.createApproval(team, {
      clientId: client.id, subjectType: "task", subjectId: "no-such-task", title: "Post",
      fileId: "file-1", fileVersion: 7, assignedApproverId: OWNER,
      artefactSha256: SHA1, idempotencyKey: "bad-2",
    })).rejects.toMatchObject({ code: "not_found" });
    expect(db.rows("approval")).toHaveLength(0);

    // submit for client approval; replay with same key = same row
    const approval = await svc.createApproval(team, {
      clientId: client.id, subjectType: "task", subjectId: task.id, title: "Post",
      fileId: "file-1", fileVersion: 7, assignedApproverId: OWNER,
      artefactSha256: SHA1, idempotencyKey: "a1",
    });
    expect(approval).toMatchObject({
      status: "PENDING", version: 1, revision: 1, makerId: TEAM,
      assignedApproverId: OWNER, artefactSha256: SHA1,
    });
    const replay = await svc.createApproval(team, {
      clientId: client.id, subjectType: "task", subjectId: task.id, title: "Post",
      fileId: "file-1", fileVersion: 7, assignedApproverId: OWNER,
      artefactSha256: SHA1, idempotencyKey: "a1",
    });
    expect(replay.id).toBe(approval.id);
    expect(db.rows("approval")).toHaveLength(1);

    // maker cannot decide; non-OWNER/APPROVER client cannot decide
    await expect(svc.decideApproval(team, approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    })).rejects.toBeDefined();
    await expect(svc.decideApproval(staff, approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    })).rejects.toBeDefined();

    // owner requests changes on exact v1; maker submits v2
    const changes = await svc.decideApproval(owner, approval.id, {
      decision: "CHANGES_REQUESTED", expectedVersion: 1, expectedRevision: 1,
      decisionNote: "Headline too small to read",
    });
    expect(changes).toMatchObject({ status: "CHANGES_REQUESTED", version: 1, revision: 2 });
    const v2 = await svc.submitApprovalVersion(team, approval.id, {
      sha256: SHA2, fileVersion: 8, expectedRevision: 2,
    });
    // exact version is the ApprovalVersion sequence (2), NOT fileVersion (8)
    expect(v2).toMatchObject({ status: "PENDING", version: 2, revision: 3, artefactSha256: SHA2 });
    const listed = await svc.listApprovals(owner);
    expect(listed).toMatchObject([{ id: approval.id, version: 2, revision: 3, artefactSha256: SHA2 }]);

    // stale decide against v1 refused; owner approves exact v2
    await expect(svc.decideApproval(owner, approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 3,
    })).rejects.toMatchObject({ reason: "STALE_VERSION" });
    const approved = await svc.decideApproval(owner, approval.id, {
      decision: "APPROVED", expectedVersion: 2, expectedRevision: 3,
    });
    expect(approved).toMatchObject({ status: "APPROVED", version: 2, decidedBy: OWNER });

    // ticket from approval: client derived, exact version in message,
    // category links back; replay is idempotent
    const ticket = await svc.createTicketFromApproval(owner, approval.id, {
      description: "Please schedule this post", idempotencyKey: "tk1",
    });
    expect(ticket).toMatchObject({
      clientId: client.id, status: "OPEN", category: `approval:${approval.id}`,
    });
    const messages = await svc.listTicketMessages(am, ticket.id);
    expect(messages).toHaveLength(1);
    expect(messages[0].body).toContain("exact version v2");
    expect(messages[0].body).toContain(SHA2);
    const ticketReplay = await svc.createTicketFromApproval(owner, approval.id, {
      description: "Please schedule this post", idempotencyKey: "tk1",
    });
    expect(ticketReplay.id).toBe(ticket.id);
    expect(db.rows("ticket")).toHaveLength(1);

    // ticket from task (staff); client cannot raise from internal task
    const taskTicket = await svc.createTicketFromTask(am, task.id, { idempotencyKey: "tk2" });
    expect(taskTicket).toMatchObject({ clientId: client.id, category: `task:${task.id}` });
    await expect(svc.createTicketFromTask(owner, task.id, { idempotencyKey: "tk3" }))
      .rejects.toBeDefined();
    expect(db.rows("ticket")).toHaveLength(2);
  });
});
