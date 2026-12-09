// Run25-D: daily work/craft/integrations fabric (B-03..B-13, D-11/D-14/D-21/D-27).
import { DomainService } from "../src/domain/domain.service";
import { seedDummyRepository } from "../src/domain/repository";
import {
  CRAFT_BY_SLUG, CRAFT_PERSISTENCE, canOpenCraftDashboard, craftEntitiesFor,
  memberCraftTypes, normalizeCraftTypes, validateCraftEntity,
} from "../src/work/craft-registry";
import {
  checkCraftAssignment, firstResponseAt, projectTicketThread,
  routeTicketCategory, slaEffectiveDueAt, validateTaskBrief,
} from "../src/work/work-fabric";
import { canClientDecide, makerOutcome } from "../src/work/approval-outcome";
import {
  MISSING_CONNECTION_TYPES, analyticsFreshness, syncStubResult,
} from "../src/integrations/integration-health";

const T0 = new Date("2026-12-08T00:00:00.000Z");
const make = () => new DomainService(seedDummyRepository(T0), () => T0);
const sa = { userId: "sa-1" }, am = { userId: "am-1" };
const team1 = { userId: "team-1" }, team2 = { userId: "team-2" };
const clientA = { userId: "client-a-user" };
const brief = { brief: "Design the launch creative set", priority: "HIGH" as const, module: "DESIGN" };

describe("task fabric (B-09/B-10)", () => {
  it("brief/priority/module are mandatory", () => {
    const s = make();
    expect(() => s.createTask(am, { projectId: "project-a", title: "x" } as never)).toThrow(/brief/);
    expect(validateTaskBrief({ title: "x", brief: "long enough brief", priority: "P1", module: "DESIGN" })[0])
      .toContain("priority");
    const t = s.createTask(am, { projectId: "project-a", title: "Post", ...brief, assigneeId: "team-1", estimateHours: 1 });
    expect(t).toMatchObject({ priority: "HIGH", module: "DESIGN", brief: brief.brief });
  });
  it("cross-craft assignment refused without override reason, allowed with", () => {
    const s = make();
    // team-1 is DESIGNER+CONTENT; ADS work must not land silently (B-09).
    expect(() => s.createTask(am, {
      projectId: "project-a", title: "Ads", brief: "Launch the Meta campaign",
      priority: "HIGH", module: "ADS", assigneeId: "team-1", estimateHours: 1,
    })).toThrow(/ADS work belongs to ADS/);
    const t = s.createTask(am, {
      projectId: "project-a", title: "Ads", brief: "Launch the Meta campaign",
      priority: "HIGH", module: "ADS", assigneeId: "team-1", estimateHours: 1,
      craftOverrideReason: "Ads specialist on leave, SA approved cover",
    });
    expect(t.craftOverrideReason).toContain("cover");
    expect(checkCraftAssignment({ module: "CRM", assigneeCrafts: [] })).toEqual({ ok: true, override: false });
  });
  it("blocked needs reason; dependency gates start", () => {
    const s = make();
    const dep = s.createTask(am, { projectId: "project-a", title: "Dep", ...brief, assigneeId: "team-1", estimateHours: 1 });
    const t = s.createTask(am, {
      projectId: "project-a", title: "Next", ...brief, assigneeId: "team-1",
      estimateHours: 1, dependsOnTaskIds: [dep.id],
    });
    expect(() => s.transitionTask(team1, t.id, "IN_PROGRESS")).toThrow(/not DONE/);
    expect(() => s.transitionTask(team1, t.id, "BLOCKED")).toThrow(/blockedReason/);
    const blocked = s.transitionTask(team1, t.id, "BLOCKED", undefined, "Waiting on client assets");
    expect(blocked.blockedReason).toBe("Waiting on client assets");
    expect(() => s.createTask(am, {
      projectId: "project-a", title: "Bad dep", ...brief, dependsOnTaskIds: ["nope"],
    })).toThrow(/does not exist/);
  });
});

describe("ticket fabric (B-12/B-13, D-14)", () => {
  it("category routes to fixing craft; unknown category refused", () => {
    expect(routeTicketCategory("WEBSITE")).toBe("WEBSITE");
    expect(routeTicketCategory("BILLING")).toBe("FINANCE_OPS");
    expect(() => routeTicketCategory("WHATEVER")).toThrow(/category/);
    const s = make();
    const t = s.createTicket(clientA, {
      clientId: "client-a", title: "Site down", priority: "P1",
      category: "WEBSITE", description: "500 on homepage", assigneeId: "team-2",
    });
    expect(t).toMatchObject({ routedCraft: "WEBSITE", category: "WEBSITE" });
    // Routed fixer (team-2, assigned client-b only) can open it (B-12).
    expect(s.getTicket(team2, t.id).id).toBe(t.id);
    expect(s.listTickets(team2).map((x) => x.id)).toContain(t.id);
  });
  it("internal note neither leaks to client nor stops first-response clock", () => {
    const s = make();
    const t = s.createTicket(clientA, { clientId: "client-a", title: "Help", priority: "P2", category: "GENERAL" });
    s.addTicketMessage(am, t.id, { body: "internal triage", internal: true });
    expect(s.getTicket(am, t.id).firstRespondedAt).toBeUndefined();
    expect(s.listTicketMessages(clientA, t.id)).toEqual([]);
    s.addTicketMessage(am, t.id, { body: "We are on it" });
    expect(s.getTicket(am, t.id).firstRespondedAt).toBe(T0.toISOString());
    const thread = [
      { id: "1", authorId: "c", authorRole: "CLIENT", body: "hi", internal: false, createdAt: "2026-12-08T00:00:00Z" },
      { id: "2", authorId: "a", authorRole: "TEAM", body: "note", internal: true, createdAt: "2026-12-08T00:10:00Z" },
      { id: "3", authorId: "a", authorRole: "TEAM", body: "reply", internal: false, createdAt: "2026-12-08T00:20:00Z" },
    ];
    expect(projectTicketThread(thread, "CLIENT").map((m) => m.id)).toEqual(["1", "3"]);
    expect(firstResponseAt(thread)).toBe("2026-12-08T00:20:00Z");
  });
  it("SLA pause shifts due and requires reason", () => {
    expect(slaEffectiveDueAt("2026-12-08T04:00:00.000Z",
      [{ pausedAt: "2026-12-08T01:00:00.000Z", resumedAt: "2026-12-08T02:00:00.000Z", reason: "waiting client" }],
      T0)).toBe("2026-12-08T05:00:00.000Z");
    expect(() => slaEffectiveDueAt("2026-12-08T04:00:00.000Z",
      [{ pausedAt: "2026-12-08T01:00:00.000Z", reason: "" }], T0)).toThrow(/reason/);
  });
});

describe("craft registry (B-05..B-08)", () => {
  it("support + finance-ops routes exist; finance-ops DB enum since R26-B", () => {
    expect(CRAFT_BY_SLUG.support).toBe("SUPPORT");
    expect(CRAFT_BY_SLUG["finance-ops"]).toBe("FINANCE_OPS");
    expect(CRAFT_PERSISTENCE.FINANCE_OPS).toBe("DB_ENUM");
    expect(CRAFT_PERSISTENCE.SUPPORT).toBe("DB_ENUM");
  });
  it("multi-hat member opens both dashboards; unknown craft rejected", () => {
    const member = { specialistTypes: ["CONTENT", "SHOOT"] };
    expect(canOpenCraftDashboard(member, "CONTENT")).toBe(true);
    expect(canOpenCraftDashboard(member, "SHOOT")).toBe(true);
    expect(canOpenCraftDashboard(member, "ADS")).toBe(false);
    expect(normalizeCraftTypes(["design", "DESIGNER", "content"])).toEqual(["DESIGNER", "CONTENT"]);
    expect(memberCraftTypes({ specialist: "video" })).toEqual(["SHOOT"]);
    expect(() => normalizeCraftTypes(["WIZARD"])).toThrow(/Unknown craft/);
  });
  it("minimum craft entities validate and label persistence honestly", () => {
    expect(craftEntitiesFor("SEO").map((e) => e.kind)).toContain("keyword");
    expect(craftEntitiesFor("FINANCE_OPS").every((e) => e.persistence === "MODEL_ONLY_SCHEMA_PENDING")).toBe(true);
    expect(validateCraftEntity("ADS", "campaign",
      { tenantId: "t1", title: "Launch", platform: "META", objective: "LEADS", dailyBudgetPaise: 50000 })).toEqual([]);
    expect(validateCraftEntity("ADS", "campaign", { tenantId: "t1", title: "x" }))
      .toEqual(expect.arrayContaining(["platform is required", "dailyBudgetPaise is required"]));
    expect(validateCraftEntity("SEO", "campaign", {})[0]).toContain("not a SEO entity");
  });
});

describe("approval loop (B-03/B-04)", () => {
  it("client OWNER decides; note required for changes; maker gets outcome", () => {
    const s = make();
    // approval-1: maker team-1, client-a. Client OWNER approves exact v1.
    expect(canClientDecide("OWNER")).toBe(true);
    expect(canClientDecide("STAFF")).toBe(false);
    expect(canClientDecide(null)).toBe(false);
    expect(() => s.decideApproval(clientA, "approval-1",
      { decision: "CHANGES_REQUESTED", expectedVersion: 1, expectedRevision: 1 })).toThrow(/decision note/);
    const decided = s.decideApproval(clientA, "approval-1", {
      decision: "CHANGES_REQUESTED", expectedVersion: 1, expectedRevision: 1,
      decisionNote: "Logo too small on mobile",
    });
    expect(decided.decisionNote).toBe("Logo too small on mobile");
    const outcome = s.getApprovalOutcome(team1, "approval-1"); // maker reads it
    expect(outcome).toMatchObject({
      version: 1, status: "CHANGES_REQUESTED",
      decisionNote: "Logo too small on mobile", nextAction: "SUBMIT_NEW_VERSION",
    });
    expect(() => s.getApprovalOutcome(team2, "approval-1")).toThrow(); // opaque
    expect(makerOutcome({ id: "a", status: "PENDING", version: 2, makerId: "m" }).nextAction)
      .toBe("WAIT_FOR_DECISION");
  });
  it("STAFF client contact cannot decide (contactType gate)", () => {
    const s = make();
    const a = s.createApproval(sa, { clientId: "client-b", subjectType: "creative", subjectId: "x", title: "B creative" });
    // client-b-user is STAFF contact for client-b.
    expect(() => s.decideApproval({ userId: "client-b-user" }, a.id,
      { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 })).toThrow(/OWNER\/APPROVER/);
    expect(sa).toBeDefined();
  });
});

describe("integrations honesty (B-15/B-16, D-21/D-27)", () => {
  it("freshness computed from sync run, never caller-typed", () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    expect(analyticsFreshness({ connectionState: "NOT_CONNECTED", freshnessMinutes: 60, now }).showFigures).toBe(false);
    expect(analyticsFreshness({ connectionState: "CONNECTED", lastSyncRun: null, freshnessMinutes: 60, now }).trust)
      .toBe("UNTRUSTED_NEVER_SYNCED");
    expect(analyticsFreshness({
      connectionState: "CONNECTED", freshnessMinutes: 60, now,
      lastSyncRun: { status: "FAILED", finishedAt: new Date("2026-12-08T11:50:00Z") },
    }).trust).toBe("UNTRUSTED_SYNC_FAILED");
    const stale = analyticsFreshness({
      connectionState: "CONNECTED", freshnessMinutes: 60, now,
      lastSyncRun: { status: "OK", finishedAt: new Date("2026-12-08T09:00:00Z") },
    });
    expect(stale.trust).toBe("STALE"); expect(stale.label).toContain("do not trust as current");
    expect(analyticsFreshness({
      connectionState: "CONNECTED", freshnessMinutes: 60, now,
      lastSyncRun: { status: "OK", finishedAt: new Date("2026-12-08T11:30:00Z") },
    }).trust).toBe("TRUSTED");
  });
  it("sync stub refuses honestly; missing connection types labelled", () => {
    const r = syncStubResult("META");
    expect(r).toMatchObject({ status: "NOT_CONNECTED", synced: false, recordsSynced: 0 });
    expect(r.requires).toContain("OAuth");
    expect(MISSING_CONNECTION_TYPES.map((c) => c.type)).toContain("SEARCH_CONSOLE");
    expect(MISSING_CONNECTION_TYPES.every((c) => c.persistence === "DB_ENUM_ADAPTER_STUB")).toBe(true);
  });
});
