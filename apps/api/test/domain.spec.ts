// Core domain engine tests — LOCAL DUMMY in-memory data only.
import { DomainService } from "../src/domain/domain.service";
import { DomainError } from "../src/domain/errors";
import { seedDummyRepository } from "../src/domain/repository";
import { REPORT_SECTIONS } from "../src/domain/types";

const T0 = new Date("2026-12-08T00:00:00.000Z");
const make = (now: () => Date = () => T0): DomainService =>
  new DomainService(seedDummyRepository(T0), now);
const sa = { userId: "sa-1" }, admin = { userId: "admin-1" }, am = { userId: "am-1" };
const team1 = { userId: "team-1" }, team2 = { userId: "team-2" };
const clientA = { userId: "client-a-user" }, clientB = { userId: "client-b-user" };
const code = (fn: () => unknown): string => {
  try { fn(); return "NO_ERROR"; } catch (e) { return e instanceof DomainError ? `${e.code}:${e.reason ?? ""}` : String(e); }
};
const fullReport = (svc: DomainService) => svc.createReport(am, {
  clientId: "client-a", title: "Monthly",
  sections: Object.fromEntries(REPORT_SECTIONS.map((s) => [s, "x"])),
  verdict: "Good", badNews: "One miss",
});

describe("isolation + roles", () => {
  it("client sees only own client/projects/tickets; cross-client get is opaque not_found", () => {
    const s = make();
    expect(s.listClients(clientA).map((c) => c.id)).toEqual(["client-a"]);
    expect(s.listProjects(clientA).every((p) => p.clientId === "client-a")).toBe(true);
    expect(code(() => s.getClient(clientA, "client-b"))).toBe("not_found:");
    expect(code(() => s.getClient(clientA, "does-not-exist"))).toBe("not_found:"); // identical shape
    expect(code(() => s.getTicket(clientB, "ticket-a1"))).toBe("not_found:");
  });
  it("AM partial assignment: assigned client-a only, client-b invisible", () => {
    const s = make();
    expect(s.listClients(am).map((c) => c.id)).toEqual(["client-a"]);
    expect(code(() => s.getClient(am, "client-b"))).toBe("not_found:");
    expect(s.listReports(am).some((r) => r.clientId === "client-b")).toBe(false);
    expect(code(() => s.createProject(am, { clientId: "client-b", title: "x" }))).toBe("not_found:");
  });
  it("Team sees own tasks only", () => {
    const s = make();
    expect(s.listTasks(team1).map((t) => t.id)).toEqual(["task-a1"]);
    expect(code(() => s.getTask(team1, "task-b1"))).toBe("not_found:");
    expect(s.listTasks(team2).map((t) => t.id)).toEqual(["task-b1"]);
  });
  it("unknown actor is forbidden; role cannot be spoofed via context", () => {
    const s = make();
    expect(code(() => s.listClients({ userId: "ghost" }))).toBe("forbidden:ACTOR");
    const spoof = { userId: "client-a-user", role: "SA" } as never;
    expect(s.listClients(spoof)).toHaveLength(1);
  });
  it("client cannot see internal files/messages; internal file absent from list", () => {
    const s = make();
    expect(s.listFiles(clientA).map((f) => f.id)).toEqual(["file-client-a"]);
    expect(s.listTicketMessages(clientA, "ticket-a1").every((m) => !m.internal)).toBe(true);
    expect(code(() => s.addTicketMessage(clientA, "ticket-a1", { body: "x", internal: true }))).toContain("forbidden");
  });
});

describe("Admin zero money", () => {
  it("money fields absent for Admin/AM/Team/Client, present for SA", () => {
    const s = make();
    for (const actor of [admin, am, team1, clientA]) {
      expect("retainerAmount" in s.getClient(actor, "client-a")).toBe(false);
    }
    expect(s.getClient(sa, "client-a").retainerAmount).toBe(100000);
    expect("estimatedValue" in s.listLeads(admin)[0]).toBe(false);
    expect("amount" in s.listAgreements(admin)[0]).toBe(false);
    expect(s.listAgreements(clientA)[0].amount).toBe(100000); // owning client sees own agreement
  });
  it("Admin money endpoint + money writes denied even with money:read grant", () => {
    const s = make();
    s.grantPermission(sa, { userId: "admin-1", permission: "money:read", expiresAt: "2027-01-01T00:00:00.000Z" });
    expect(code(() => s.getClientMoney(admin, "client-a"))).toBe("forbidden:MONEY_FORBIDDEN");
    expect(code(() => s.createClient(admin, { name: "C", retainerAmount: 1 }))).toBe("forbidden:MONEY_FORBIDDEN");
    expect(code(() => s.createLead(admin, { name: "L", company: "Co", estimatedValue: 1 }))).toBe("forbidden:MONEY_FORBIDDEN");
    expect(s.getClientMoney(sa, "client-a").retainerAmount).toBe(100000);
    expect(s.createClient(admin, { name: "Client C (dummy)" }).name).toContain("Client C");
  });
});

describe("grants expiry/revocation", () => {
  it("grant enables, expiry and revocation disable", () => {
    let now = T0; const s = make(() => now);
    expect(code(() => s.updateSetting(team1, { key: "k", value: 1 }))).toContain("forbidden");
    const g = s.grantPermission(sa, { userId: "team-1", permission: "settings:write", expiresAt: "2026-12-09T00:00:00.000Z" });
    expect(s.updateSetting(team1, { key: "k", value: 1 }).value).toBe(1);
    now = new Date("2026-12-10T00:00:00.000Z"); // expired
    expect(code(() => s.updateSetting(team1, { key: "k", value: 2 }))).toContain("forbidden");
    now = T0; s.revokeGrant(sa, g.id);
    expect(code(() => s.updateSetting(team1, { key: "k", value: 3 }))).toContain("forbidden");
    expect(code(() => s.grantPermission(admin, { userId: "team-1", permission: "settings:write", expiresAt: "2027-01-01T00:00:00.000Z" }))).toContain("forbidden");
  });
});

describe("approvals: maker!=approver, version lock, optimistic concurrency", () => {
  it("self-approval blocked; assigned AM can approve; stale version conflicts", () => {
    const s = make();
    expect(code(() => s.decideApproval(team1, "approval-1", { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 })))
      .toBe("forbidden:SELF_APPROVAL");
    expect(code(() => s.decideApproval(am, "approval-1", { decision: "APPROVED", expectedVersion: 99, expectedRevision: 1 })))
      .toBe("conflict:STALE_VERSION");
    const ok = s.decideApproval(am, "approval-1", { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 });
    expect(ok.status).toBe("APPROVED"); expect(ok.decidedBy).toBe("am-1");
    expect(code(() => s.decideApproval(sa, "approval-1", { decision: "REJECTED", expectedVersion: 1, expectedRevision: 2 })))
      .toBe("conflict:INVALID_TRANSITION");
  });
  it("new version invalidates prior expectedVersion", () => {
    const s = make();
    s.decideApproval(am, "approval-1", { decision: "CHANGES_REQUESTED", expectedVersion: 1, expectedRevision: 1, decisionNote: "Fix the headline spacing" });
    const v2 = s.submitApprovalVersion(team1, "approval-1");
    expect(v2.version).toBe(2); expect(v2.status).toBe("PENDING");
    expect(code(() => s.decideApproval(am, "approval-1", { decision: "APPROVED", expectedVersion: 1, expectedRevision: v2.revision })))
      .toBe("conflict:STALE_VERSION");
  });
});

describe("reports: draft invisibility + publish gate", () => {
  it("client sees published only; draft get is opaque not_found", () => {
    const s = make();
    expect(s.listReports(clientA).map((r) => r.id)).toEqual(["report-published-a"]);
    expect(code(() => s.getReport(clientA, "report-draft-a"))).toBe("not_found:");
    expect(s.getReport(clientA, "report-published-a").status).toBe("PUBLISHED");
    expect(s.listReports(clientB)).toEqual([]);
  });
  it("publish gate blocks incomplete sections/verdict/bad-news and unapproved reports", () => {
    const s = make();
    expect(code(() => s.publishReport(sa, "report-draft-a"))).toBe("validation:PUBLISH_GATE");
    const r = fullReport(s);
    expect(code(() => s.publishReport(sa, r.id))).toBe("conflict:PUBLISH_GATE"); // not approved yet
    expect(code(() => s.publishReport(am, r.id))).toBe("forbidden:SELF_PUBLISH"); // maker cannot publish
    s.submitReport(am, r.id);
    expect(code(() => s.approveReport(am, r.id, 1))).toBe("forbidden:SELF_APPROVAL");
    s.approveReport(sa, r.id, 1);
    const published = s.publishReport(sa, r.id);
    expect(published.status).toBe("PUBLISHED");
    expect(s.getReport(clientA, r.id).id).toBe(r.id); // now client-visible
  });
  it("editing an approved report invalidates approval; publish then blocked", () => {
    const s = make(); const r = fullReport(s);
    s.submitReport(am, r.id); s.approveReport(sa, r.id, 1);
    const edited = s.updateReport(am, r.id, { verdict: "Changed" });
    expect(edited.status).toBe("DRAFT"); expect(edited.version).toBe(2);
    expect(code(() => s.publishReport(sa, r.id))).toBe("conflict:PUBLISH_GATE");
  });
});

describe("state machines, SLA, workload", () => {
  it("invalid transitions rejected across entities", () => {
    const s = make();
    expect(code(() => s.transitionLead(sa, "lead-1", "WON"))).toBe("conflict:INVALID_TRANSITION");
    expect(s.transitionLead(sa, "lead-1", "CONTACTED").status).toBe("CONTACTED");
    expect(code(() => s.transitionTask(team1, "task-a1", "DONE"))).toBe("conflict:INVALID_TRANSITION");
    expect(s.transitionTask(team1, "task-a1", "IN_PROGRESS").status).toBe("IN_PROGRESS");
    expect(code(() => s.transitionTicket(am, "ticket-a1", "CLOSED"))).toBe("conflict:INVALID_TRANSITION");
    expect(code(() => s.transitionAgreement(sa, "agreement-a", "VOID"))).toBe("conflict:INVALID_TRANSITION");
  });
  it("ticket SLA clocks: P1 response 1h / resolution 4h, breach flags by clock", () => {
    let now = T0; const s = make(() => now);
    const t = s.createTicket(clientA, { clientId: "client-a", title: "Help", priority: "P1", category: "GENERAL" });
    expect(t.sla.responseDueAt).toBe("2026-12-08T01:00:00.000Z");
    expect(t.sla.resolutionDueAt).toBe("2026-12-08T04:00:00.000Z");
    expect(t.sla.responseBreached).toBe(false);
    now = new Date("2026-12-08T05:00:00.000Z");
    const late = s.getTicket(am, t.id);
    expect(late.sla.responseBreached).toBe(true);
    expect(late.sla.resolutionBreached).toBe(true);
    s.addTicketMessage(am, t.id, { body: "On it" }); // first response recorded (late)
    expect(s.getTicket(am, t.id).firstRespondedAt).toBe("2026-12-08T05:00:00.000Z");
    expect(s.getTicket(am, t.id).sla.responseBreached).toBe(true);
  });
  it("workload capacity check blocks over-assignment", () => {
    const s = make(); // team-1 capacity 10h, already 4h open
    expect(s.getWorkload(team1, "team-1")).toMatchObject({ allocatedOpenHours: 4, remainingHours: 6 });
    expect(code(() => s.createTask(am, { projectId: "project-a", title: "Big", brief: "Design the full campaign set", priority: "HIGH", module: "DESIGN", assigneeId: "team-1", estimateHours: 7 })))
      .toBe("conflict:CAPACITY_EXCEEDED");
    const ok = s.createTask(am, { projectId: "project-a", title: "Fits", brief: "Design the full campaign set", priority: "HIGH", module: "DESIGN", assigneeId: "team-1", estimateHours: 6 });
    expect(ok.assigneeId).toBe("team-1");
    expect(s.getWorkload(sa, "team-1").remainingHours).toBe(0);
    expect(code(() => s.getWorkload(clientA, "team-1"))).toContain("forbidden");
  });
});

describe("idempotency + audit", () => {
  it("idempotent replay returns same entity, no duplicate, no extra audit; payload mismatch conflicts", () => {
    const s = make();
    const dto = { projectId: "project-a", title: "Once", brief: "Shoot the product reel end to end", priority: "MEDIUM" as const, module: "SHOOT", assigneeId: "team-2", estimateHours: 2, idempotencyKey: "k-1" };
    const first = s.createTask(am, dto);
    const auditCount = s.listAudit(sa).length;
    const replay = s.createTask(am, dto);
    expect(replay.id).toBe(first.id);
    expect(s.listAudit(sa)).toHaveLength(auditCount);
    expect(s.listTasks(sa).filter((t) => t.title === "Once")).toHaveLength(1);
    expect(code(() => s.createTask(am, { ...dto, title: "Different" }))).toBe("conflict:IDEMPOTENCY_MISMATCH");
  });
  it("every mutation writes an audit event with actor/action/entity", () => {
    const s = make();
    s.createClient(sa, { name: "Client C (dummy)" });
    s.transitionLead(admin, "lead-1", "CONTACTED");
    s.updateSetting(sa, { key: "x", value: true });
    const audit = s.listAudit(sa);
    expect(audit.map((a) => a.action)).toEqual(["client.create", "lead.transition", "settings.update"]);
    expect(audit.every((a) => a.actorId && a.entityId && a.seq > 0)).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("100000"); // no money in audit details
    expect(code(() => s.listAudit(am))).toContain("forbidden");
    expect(code(() => s.listAudit(admin))).toContain("forbidden");
  });
  it("settings: SA writes, Admin/Client denied without grant", () => {
    const s = make();
    expect(s.updateSetting(sa, { key: "agency.name", value: "Mad Hunt Media" }).value).toBe("Mad Hunt Media");
    expect(code(() => s.updateSetting(admin, { key: "k", value: 1 }))).toContain("forbidden");
    expect(code(() => s.getSettings(clientA))).toContain("forbidden");
  });
});

describe("guardian probe regressions", () => {
  it("Admin sees no reports; client sees no internal tasks; AM workload own only", () => {
    const s = make();
    expect(s.listReports(admin)).toEqual([]);
    expect(s.listTasks(clientA)).toEqual([]);
    expect(code(() => s.getWorkload(am, "team-1"))).toContain("forbidden");
    expect(s.getWorkload(am, "am-1").userId).toBe("am-1");
  });
  it("garbage approval decision rejected", () => {
    const s = make();
    const a = s.listApprovals(sa)[0];
    expect(code(() => s.decideApproval(am, a.id, { decision: "GARBAGE" as never, expectedVersion: a.version, expectedRevision: a.revision })))
      .toContain("validation");
  });
});
