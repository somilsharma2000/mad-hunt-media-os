// R26 RETIRED AS RUNTIME TRUTH: pure logic / test fixture only.
// Canonical runtime path is the DB service named in run26/a-one-truth
// docs; nothing in app.module/domain.module wires this store.
// In-memory repository — LOCAL / DUMMY DATA ONLY.
// Not persistence, not production storage, no live claim. Coordinator swaps
// this for a real repository behind the same shape later.
import type {
  Agreement, Approval, Assignment, AuditEvent, Client, FileMeta, Grant, Lead,
  Project, Report, Setting, Task, Ticket, TicketMessage, User,
} from "./types";
import { REPORT_SECTIONS } from "./types";

export interface IdempotencyRecord { fingerprint: string; result: unknown }

export class InMemoryDomainRepository {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  /** Which seed populated this repo; home summary reports it honestly. */
  seedKind: "LOCAL_ROSTER_SEED" | "LOCAL_DUMMY_IN_MEMORY" = "LOCAL_DUMMY_IN_MEMORY";
  users = new Map<string, User>();
  grants = new Map<string, Grant>();
  clients = new Map<string, Client>();
  assignments = new Map<string, Assignment>();
  leads = new Map<string, Lead>();
  projects = new Map<string, Project>();
  tasks = new Map<string, Task>();
  approvals = new Map<string, Approval>();
  tickets = new Map<string, Ticket>();
  ticketMessages = new Map<string, TicketMessage>();
  reports = new Map<string, Report>();
  files = new Map<string, FileMeta>();
  agreements = new Map<string, Agreement>();
  settings = new Map<string, Setting>();
  audit: AuditEvent[] = [];
  idempotency = new Map<string, IdempotencyRecord>();
  private counter = 0;
  /** Monotonic id that NEVER reuses an existing one. The counter starts
   *  at 0 while seeds carry ids like "lead-1"/"asg-1"/"msg-2", so a
   *  blind `${prefix}-${++counter}` collided with (and overwrote) the
   *  seeded record on first create (Run17 Track B). Skip any candidate
   *  already present in any collection, whatever the prefix. */
  nextId(prefix: string): string {
    let id: string;
    do {
      this.counter += 1;
      id = `${prefix}-${this.counter}`;
    } while (this.hasId(id));
    return id;
  }
  private hasId(id: string): boolean {
    return (
      this.users.has(id) || this.grants.has(id) || this.clients.has(id) ||
      this.assignments.has(id) || this.leads.has(id) || this.projects.has(id) ||
      this.tasks.has(id) || this.approvals.has(id) || this.tickets.has(id) ||
      this.ticketMessages.has(id) || this.reports.has(id) || this.files.has(id) ||
      this.agreements.has(id) || this.settings.has(id) ||
      this.audit.some((a) => a.id === id)
    );
  }
}

const fullSections = (): Record<string, string> =>
  Object.fromEntries(REPORT_SECTIONS.map((s) => [s, `${s} (dummy)`]));

/** TEST FIXTURE ONLY (domain.spec etc.): two dummy clients with dummy
 *  retainers, AM assigned to client-a only, draft + published report.
 *  Runtime wiring must use seedRosterRepository() — never this. */
export function seedDummyRepository(now: Date = new Date("2026-12-08T00:00:00.000Z")): InMemoryDomainRepository {
  const r = new InMemoryDomainRepository();
  const iso = now.toISOString();
  const users: User[] = [
    { id: "sa-1", name: "Super Admin (dummy)", role: "SA", capacityHoursPerWeek: 40, active: true },
    { id: "admin-1", name: "Admin (dummy)", role: "ADMIN", capacityHoursPerWeek: 40, active: true },
    { id: "am-1", name: "Account Manager (dummy)", role: "AM", capacityHoursPerWeek: 40, active: true },
    { id: "team-1", name: "Designer (dummy)", role: "TEAM", specialist: "design", specialistTypes: ["DESIGNER", "CONTENT"], capacityHoursPerWeek: 10, active: true },
    { id: "team-2", name: "Editor (dummy)", role: "TEAM", specialist: "video", capacityHoursPerWeek: 40, active: true },
    { id: "client-a-user", name: "Client A user (dummy)", role: "CLIENT", clientId: "client-a", contactType: "OWNER", capacityHoursPerWeek: 0, active: true },
    { id: "client-b-user", name: "Client B user (dummy)", role: "CLIENT", clientId: "client-b", contactType: "STAFF", capacityHoursPerWeek: 0, active: true },
  ];
  users.forEach((u) => r.users.set(u.id, u));
  r.clients.set("client-a", { id: "client-a", name: "Client A (dummy)", status: "ACTIVE", retainerAmount: 100000, currency: "INR" });
  r.clients.set("client-b", { id: "client-b", name: "Client B (dummy)", status: "ACTIVE", retainerAmount: 200000, currency: "INR" });
  // Partial AM assignment: am-1 -> client-a ONLY. team-1 -> A, team-2 -> B.
  r.assignments.set("asg-1", { id: "asg-1", userId: "am-1", clientId: "client-a", kind: "AM", active: true });
  r.assignments.set("asg-2", { id: "asg-2", userId: "team-1", clientId: "client-a", kind: "TEAM", active: true });
  r.assignments.set("asg-3", { id: "asg-3", userId: "team-2", clientId: "client-b", kind: "TEAM", active: true });
  r.leads.set("lead-1", { id: "lead-1", name: "Lead One (dummy)", company: "Dummy Co", status: "NEW", ownerId: "am-1", estimatedValue: 50000 });
  r.projects.set("project-a", { id: "project-a", clientId: "client-a", title: "Project A (dummy)", status: "ACTIVE" });
  r.projects.set("project-b", { id: "project-b", clientId: "client-b", title: "Project B (dummy)", status: "ACTIVE" });
  r.tasks.set("task-a1", { id: "task-a1", projectId: "project-a", clientId: "client-a", title: "Design post (dummy)", assigneeId: "team-1", status: "TODO", estimateHours: 4 });
  r.tasks.set("task-b1", { id: "task-b1", projectId: "project-b", clientId: "client-b", title: "Edit reel (dummy)", assigneeId: "team-2", status: "TODO", estimateHours: 6 });
  r.approvals.set("approval-1", {
    id: "approval-1", clientId: "client-a", subjectType: "creative", subjectId: "task-a1",
    title: "Creative approval (dummy)", makerId: "team-1", status: "PENDING", version: 1, revision: 1,
  });
  r.tickets.set("ticket-a1", {
    id: "ticket-a1", clientId: "client-a", title: "Access issue (dummy)", priority: "P1", status: "OPEN",
    createdAt: iso,
    firstResponseDueAt: new Date(now.getTime() + 1 * 3600_000).toISOString(),
    resolutionDueAt: new Date(now.getTime() + 4 * 3600_000).toISOString(),
  });
  r.ticketMessages.set("msg-1", { id: "msg-1", ticketId: "ticket-a1", authorId: "client-a-user", body: "Need help (dummy)", internal: false, createdAt: iso });
  r.ticketMessages.set("msg-2", { id: "msg-2", ticketId: "ticket-a1", authorId: "am-1", body: "Internal note (dummy)", internal: true, createdAt: iso });
  r.reports.set("report-draft-a", {
    id: "report-draft-a", clientId: "client-a", title: "Draft report A (dummy)", status: "DRAFT",
    makerId: "am-1", sections: { summary: "only summary (dummy)" }, version: 1, revision: 1,
  });
  r.reports.set("report-published-a", {
    id: "report-published-a", clientId: "client-a", title: "Published report A (dummy)", status: "PUBLISHED",
    makerId: "am-1", sections: fullSections(), verdict: "On track (dummy)", badNews: "One ad set underperformed (dummy)",
    version: 1, revision: 3, approvedVersion: 1, approvedBy: "sa-1", publishedAt: iso,
  });
  r.reports.set("report-draft-b", {
    id: "report-draft-b", clientId: "client-b", title: "Draft report B (dummy)", status: "DRAFT",
    makerId: "team-2", sections: {}, version: 1, revision: 1,
  });
  r.files.set("file-internal-a", { id: "file-internal-a", clientId: "client-a", name: "internal-notes.pdf", mime: "application/pdf", sizeBytes: 1024, visibility: "INTERNAL", uploadedBy: "am-1" });
  r.files.set("file-client-a", { id: "file-client-a", clientId: "client-a", name: "brand-kit.pdf", mime: "application/pdf", sizeBytes: 2048, visibility: "CLIENT", uploadedBy: "am-1" });
  r.agreements.set("agreement-a", { id: "agreement-a", clientId: "client-a", title: "Retainer agreement (dummy)", status: "SIGNED", amount: 100000, signedAt: iso });
  r.settings.set("agency.name", { key: "agency.name", value: "Mad Hunt Media (dummy setting)", updatedBy: "sa-1", updatedAt: iso });
  return r;
}

/** Evidenced roster (Run14): name + how it entered the OS. Evidence is
 *  not operating data — every entry is SETUP_PENDING with NO retainer,
 *  contacts, assignments, projects or metrics until setup supplies them.
 *  Sina: logo asset only, entity not independently verified. */
export const ROSTER_SEED = [
  { id: "cloudsetu", name: "CloudSetu", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO" },
  { id: "sina", name: "Sina", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO" },
  { id: "gudha-gems", name: "Gudha Gems", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO" },
  { id: "ananta-diagnostics", name: "Ananta Diagnostics", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO" },
  { id: "propil", name: "PROPIL", relationshipKind: "WEBSITE_LOGO_ROSTER", evidenceKind: "WEBSITE_LOGO" },
  { id: "roop-by-manisha", name: "Roop by Manisha", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "WEBSITE_LOGO_AND_CASE_STUDY" },
  { id: "skilluplemon", name: "SkillUpLemon", relationshipKind: "HOUSE_CLIENT", evidenceKind: "WEBSITE_CASE_STUDY" },
  { id: "tr-health-club", name: "TR Health Club", relationshipKind: "SOCIAL_EVIDENCE_CLIENT", evidenceKind: "SOCIAL_EVIDENCE" },
  { id: "vaanijyam", name: "Vaanijyam", relationshipKind: "SOCIAL_EVIDENCE_CLIENT", evidenceKind: "SOCIAL_EVIDENCE" },
] as const;

/** Runtime seed until the DB-backed repository lands: the 9 evidenced
 *  roster clients, all SETUP_PENDING, zero money (retainerAmount null).
 *  Staff users stay labelled dummy placeholders (guard identity is a DB
 *  UUID — actor lookup against these ids is a known wiring gap, not a
 *  login path); NO assignments or client users are invented for real
 *  brands, so AM/Team/Client scopes are honestly empty. */
export function seedRosterRepository(): InMemoryDomainRepository {
  const r = new InMemoryDomainRepository();
  r.seedKind = "LOCAL_ROSTER_SEED";
  const users: User[] = [
    { id: "sa-1", name: "Super Admin (dummy)", role: "SA", capacityHoursPerWeek: 40, active: true },
    { id: "admin-1", name: "Admin (dummy)", role: "ADMIN", capacityHoursPerWeek: 40, active: true },
    { id: "am-1", name: "Account Manager (dummy)", role: "AM", capacityHoursPerWeek: 40, active: true },
    { id: "team-1", name: "Team member (dummy)", role: "TEAM", capacityHoursPerWeek: 40, active: true },
  ];
  users.forEach((u) => r.users.set(u.id, u));
  for (const c of ROSTER_SEED) {
    r.clients.set(c.id, {
      id: c.id, name: c.name, status: "SETUP_PENDING",
      retainerAmount: null, currency: "INR",
      relationshipKind: c.relationshipKind, evidenceKind: c.evidenceKind,
    });
  }
  return r;
}
