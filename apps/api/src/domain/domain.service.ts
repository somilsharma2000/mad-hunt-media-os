// R26 RETIRED AS RUNTIME TRUTH: pure logic / test fixture only.
// Canonical runtime path is the DB service named in run26/a-one-truth
// docs; nothing in app.module/domain.module wires this store.
// Framework-light core domain engine over LOCAL DUMMY in-memory data.
// Rules enforced here (not in UI): role isolation, Admin zero-money,
// approver != maker, version lock + optimistic concurrency, report publish
// gate, ticket SLA clocks, workload capacity, audit-per-mutation,
// idempotent commands, opaque not_found for cross-client probing.
import { conflict, forbidden, notFoundOpaque, validation } from "./errors";
import { memberCraftTypes, type WorkModule } from "../work/craft-registry";
import {
  checkCraftAssignment, dependencyProblems, routeTicketCategory,
  validateBlockedTransition, validateTaskBrief,
} from "../work/work-fabric";
import { canClientDecide, canReadMakerOutcome, makerOutcome, validateDecisionNote, type MakerOutcome } from "../work/approval-outcome";
import { InMemoryDomainRepository, seedRosterRepository } from "./repository";
import {
  REPORT_SECTIONS,
  type ActorContext, type Agreement, type AgreementStatus, type Approval, type Assignment,
  type AuditEvent, type Client, type ClientStatus, type CreateAgreementDto, type CreateApprovalDto,
  type CreateClientDto, type CreateFileDto, type CreateLeadDto, type CreateProjectDto,
  type CreateReportDto, type CreateTaskDto, type CreateTicketDto, type CreateUserDto,
  type DecideApprovalDto, type FileMeta, type Grant, type HomeSummary, type GrantDto, type AssignDto, type Lead,
  type LeadStatus, type Role, type Permission, type Project, type ProjectStatus, type Report, type Setting,
  type Task, type TaskStatus, type Ticket, type TicketMessage, type TicketPriority, type TicketStatus,
  type TicketView, type UpdateReportDto, type UpdateSettingDto, type User, type Workload, type AddMessageDto,
} from "./types";

const clone = <T>(v: T): T => structuredClone(v);
const req = (v: unknown, field: string): void => {
  if (typeof v !== "string" || v.trim() === "") throw validation(`${field} is required`, "REQUIRED");
};
const SLA_HOURS: Record<TicketPriority, { response: number; resolution: number }> = {
  P1: { response: 1, resolution: 4 }, P2: { response: 4, resolution: 24 },
  P3: { response: 8, resolution: 72 }, P4: { response: 24, resolution: 120 },
};
const TRANSITIONS: Record<string, Record<string, string[]>> = {
  lead: { NEW: ["CONTACTED", "LOST"], CONTACTED: ["QUALIFIED", "LOST"], QUALIFIED: ["PROPOSAL", "LOST"], PROPOSAL: ["WON", "LOST"], WON: [], LOST: [] },
  project: { PLANNED: ["ACTIVE", "CANCELLED"], ACTIVE: ["ON_HOLD", "DONE", "CANCELLED"], ON_HOLD: ["ACTIVE", "CANCELLED"], DONE: [], CANCELLED: [] },
  task: { TODO: ["IN_PROGRESS", "BLOCKED", "CANCELLED"], IN_PROGRESS: ["IN_REVIEW", "BLOCKED", "DONE", "CANCELLED"], IN_REVIEW: ["IN_PROGRESS", "DONE", "BLOCKED"], BLOCKED: ["TODO", "IN_PROGRESS", "CANCELLED"], DONE: [], CANCELLED: [] },
  ticket: { OPEN: ["IN_PROGRESS", "WAITING_CLIENT", "RESOLVED"], IN_PROGRESS: ["WAITING_CLIENT", "RESOLVED"], WAITING_CLIENT: ["IN_PROGRESS", "RESOLVED"], RESOLVED: ["CLOSED", "IN_PROGRESS"], CLOSED: [] },
  agreement: { DRAFT: ["SENT", "VOID"], SENT: ["SIGNED", "EXPIRED", "VOID"], SIGNED: [], EXPIRED: ["VOID"], VOID: [] },
  client: {
    SETUP_PENDING: ["ONBOARDING", "ARCHIVED"], ONBOARDING: ["ACTIVE", "PAUSED", "ARCHIVED"],
    ACTIVE: ["PAUSED", "OFFBOARDING"], PAUSED: ["ACTIVE", "OFFBOARDING"],
    OFFBOARDING: ["ARCHIVED", "CHURNED"], ARCHIVED: [], CHURNED: [],
  },
};
const OPEN_TASK: TaskStatus[] = ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"];

export class DomainService {
  constructor(
    readonly repo: InMemoryDomainRepository = seedRosterRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---------- actor / grants / scope ----------
  private actor(ctx: ActorContext): User {
    const u = ctx?.userId ? this.repo.users.get(ctx.userId) : undefined;
    if (u) {
      if (!u.active) throw forbidden("Unknown or inactive actor", "ACTOR");
      return u;
    }
    // D-01: a real guard-authenticated DB user (UUID) is not a seed user.
    // Map the guard-derived DB identity to an ephemeral domain actor —
    // NOT inserted into the seed repo (no fake roster membership), so
    // SA/Admin get agency scope, CLIENT is bound to its DB tenant, and
    // AM/Team scope stays honestly empty until assignments are DB-backed
    // (seed assignment ids cannot match DB tenant ids; nothing invented).
    // VENDOR/AUDITOR have no domain role: fail closed.
    const roleMap: Record<string, Role> = {
      SUPER_ADMIN: "SA", ADMIN: "ADMIN", ACCOUNT_MANAGER: "AM",
      TEAM: "TEAM", CLIENT: "CLIENT",
    };
    const role = ctx?.dbRole ? roleMap[ctx.dbRole] : undefined;
    if (!ctx?.userId || !role || ctx.isActive === false) {
      throw forbidden("Unknown or inactive actor", "ACTOR");
    }
    if (role === "CLIENT" && !ctx.tenantId) throw forbidden("Unknown or inactive actor", "ACTOR");
    return {
      id: ctx.userId, name: "DB user", role,
      clientId: role === "CLIENT" ? (ctx.tenantId as string) : undefined,
      contactType: ctx.contactType ?? undefined,
      specialistTypes: ctx.specialistTypes,
      capacityHoursPerWeek: 40, active: true,
    };
  }
  private hasGrant(u: User, permission: Permission, clientId?: string): boolean {
    const t = this.now().getTime();
    return [...this.repo.grants.values()].some((g) =>
      g.userId === u.id && g.permission === permission && !g.revokedAt &&
      g.expiresAt !== null && new Date(g.expiresAt).getTime() > t && (!g.clientId || g.clientId === clientId));
  }
  private assignedClientIds(u: User): Set<string> {
    return new Set([...this.repo.assignments.values()]
      .filter((a) => a.userId === u.id && a.active).map((a) => a.clientId));
  }
  /** Client-scope visibility. SA/Admin all; AM/Team assigned only; Client own only. */
  private canSeeClient(u: User, clientId: string): boolean {
    if (u.role === "SA" || u.role === "ADMIN") return true;
    if (u.role === "CLIENT") return u.clientId === clientId;
    return this.assignedClientIds(u).has(clientId);
  }
  private requireClientScope(u: User, clientId: string): void {
    if (!this.repo.clients.has(clientId) || !this.canSeeClient(u, clientId)) throw notFoundOpaque();
  }
  private isMoneyViewer(u: User): boolean { return u.role === "SA"; } // list/detail projection; Admin zero money; grants never override
  /** Dedicated money read: SA, or AM for an ASSIGNED client only
   *  (mirrors RLS AM assigned-money). Admin/Team/Client never; a
   *  money:read grant never widens this. */
  private canReadClientMoney(u: User, clientId: string): boolean {
    return u.role === "SA" || (u.role === "AM" && this.assignedClientIds(u).has(clientId));
  }
  private projectClient(u: User, c: Client): Client {
    const out = clone(c); if (!this.isMoneyViewer(u)) delete out.retainerAmount; return out;
  }
  private projectLead(u: User, l: Lead): Lead {
    const out = clone(l); if (!this.isMoneyViewer(u)) delete out.estimatedValue; return out;
  }
  private projectAgreement(u: User, a: Agreement): Agreement {
    const out = clone(a);
    const owningClient = u.role === "CLIENT" && u.clientId === a.clientId;
    if (!this.isMoneyViewer(u) && !owningClient) delete out.amount;
    return out;
  }
  private audit(u: User, action: string, entityType: string, entityId: string, details: Record<string, unknown> = {}): void {
    this.repo.audit.push({
      id: this.repo.nextId("audit"), seq: this.repo.audit.length + 1,
      at: this.now().toISOString(), actorId: u.id, action, entityType, entityId, details,
    });
  }
  private idempotent<T>(u: User, action: string, key: string | undefined, payload: unknown, fn: () => T): T {
    if (!key) return fn();
    const storeKey = `${u.id}:${action}:${key}`;
    const fingerprint = JSON.stringify(payload ?? null);
    const prior = this.repo.idempotency.get(storeKey);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw conflict("Idempotency key reused with different payload", "IDEMPOTENCY_MISMATCH");
      return clone(prior.result) as T;
    }
    const result = fn();
    this.repo.idempotency.set(storeKey, { fingerprint, result: clone(result) });
    return result;
  }
  private transition(kind: string, from: string, to: string): void {
    if (!(TRANSITIONS[kind]?.[from] ?? []).includes(to)) {
      throw conflict(`Invalid ${kind} transition ${from} -> ${to}`, "INVALID_TRANSITION");
    }
  }

  // ---------- users / grants / assignments ----------
  listUsers(ctx: ActorContext): User[] {
    const u = this.actor(ctx); const all = [...this.repo.users.values()];
    if (u.role === "SA" || u.role === "ADMIN") return clone(all);
    if (u.role === "AM") {
      const mine = this.assignedClientIds(u);
      const ids = new Set([u.id, ...[...this.repo.assignments.values()]
        .filter((a) => a.active && mine.has(a.clientId)).map((a) => a.userId)]);
      return clone(all.filter((x) => ids.has(x.id)));
    }
    return clone(all.filter((x) => x.id === u.id));
  }
  createUser(ctx: ActorContext, dto: CreateUserDto): User {
    const u = this.actor(ctx);
    return this.idempotent(u, "createUser", dto.idempotencyKey, dto, () => {
      if (u.role !== "SA") throw forbidden("Only SA creates users");
      req(dto.name, "name");
      if (dto.role === "CLIENT" && !dto.clientId) throw validation("CLIENT user requires clientId");
      if (dto.clientId && !this.repo.clients.has(dto.clientId)) throw validation("clientId does not exist");
      const user: User = {
        id: this.repo.nextId("user"), name: dto.name, role: dto.role, specialist: dto.specialist,
        clientId: dto.clientId, capacityHoursPerWeek: dto.capacityHoursPerWeek ?? 40, active: true,
      };
      this.repo.users.set(user.id, user);
      this.audit(u, "user.create", "user", user.id, { role: user.role });
      return clone(user);
    });
  }
  grantPermission(ctx: ActorContext, dto: GrantDto): Grant {
    const u = this.actor(ctx);
    return this.idempotent(u, "grantPermission", dto.idempotencyKey, dto, () => {
      if (u.role !== "SA") throw forbidden("Only SA grants permissions");
      if (!this.repo.users.has(dto.userId)) throw validation("userId does not exist");
      if (!(new Date(dto.expiresAt).getTime() > this.now().getTime())) throw validation("expiresAt must be in the future");
      const g: Grant = { id: this.repo.nextId("grant"), ...dto, grantedBy: u.id };
      delete (g as Partial<GrantDto>).idempotencyKey;
      this.repo.grants.set(g.id, g);
      this.audit(u, "grant.create", "grant", g.id, { userId: g.userId, permission: g.permission, clientId: g.clientId });
      return clone(g);
    });
  }
  revokeGrant(ctx: ActorContext, grantId: string, idempotencyKey?: string): Grant {
    const u = this.actor(ctx);
    return this.idempotent(u, "revokeGrant", idempotencyKey, { grantId }, () => {
      if (u.role !== "SA") throw forbidden("Only SA revokes grants");
      const g = this.repo.grants.get(grantId); if (!g) throw notFoundOpaque();
      if (!g.revokedAt) { g.revokedAt = this.now().toISOString(); this.audit(u, "grant.revoke", "grant", g.id, {}); }
      return clone(g);
    });
  }
  listGrants(ctx: ActorContext, userId?: string): Grant[] {
    const u = this.actor(ctx);
    const target = userId ?? u.id;
    if (u.role !== "SA" && target !== u.id) throw forbidden("Can only list own grants");
    return clone([...this.repo.grants.values()].filter((g) => g.userId === target));
  }
  assignUserToClient(ctx: ActorContext, dto: AssignDto): Assignment {
    const u = this.actor(ctx);
    return this.idempotent(u, "assignUserToClient", dto.idempotencyKey, dto, () => {
      if (u.role !== "SA" && u.role !== "ADMIN") throw forbidden("Only SA/Admin assign people to clients");
      const target = this.repo.users.get(dto.userId);
      if (!target || !this.repo.clients.has(dto.clientId)) throw validation("userId/clientId does not exist");
      if (target.role !== dto.kind) throw validation(`Assignment kind ${dto.kind} does not match user role ${target.role}`);
      const existing = [...this.repo.assignments.values()]
        .find((a) => a.userId === dto.userId && a.clientId === dto.clientId && a.active);
      if (existing) return clone(existing);
      const a: Assignment = { id: this.repo.nextId("asg"), userId: dto.userId, clientId: dto.clientId, kind: dto.kind, active: true };
      this.repo.assignments.set(a.id, a);
      this.audit(u, "assignment.create", "assignment", a.id, { userId: a.userId, clientId: a.clientId, kind: a.kind });
      return clone(a);
    });
  }

  // ---------- clients / leads ----------
  listClients(ctx: ActorContext): Client[] {
    const u = this.actor(ctx);
    return [...this.repo.clients.values()].filter((c) => this.canSeeClient(u, c.id)).map((c) => this.projectClient(u, c));
  }
  getClient(ctx: ActorContext, id: string): Client {
    const u = this.actor(ctx); this.requireClientScope(u, id);
    return this.projectClient(u, this.repo.clients.get(id) as Client);
  }
  getClientMoney(ctx: ActorContext, id: string): { clientId: string; retainerAmount: number | null; currency: string } {
    const u = this.actor(ctx); this.requireClientScope(u, id);
    if (!this.canReadClientMoney(u, id)) throw forbidden("Money is Super Admin / assigned AM only", "MONEY_FORBIDDEN");
    const c = this.repo.clients.get(id) as Client;
    // null = not added yet (setup pending); never coerced to 0.
    return { clientId: c.id, retainerAmount: c.retainerAmount ?? null, currency: c.currency };
  }
  /** GET /domain/home/summary — counts over the actor-scoped roster.
   *  retainerTotal only for money readers (SA scoped-all, AM assigned)
   *  and only when a scoped retainer actually exists; the setup-pending
   *  roster therefore reports null, not a zero total. */
  getHomeSummary(ctx: ActorContext): HomeSummary {
    const u = this.actor(ctx);
    const scoped = [...this.repo.clients.values()].filter((c) => this.canSeeClient(u, c.id));
    const count = (st: ClientStatus) => scoped.filter((c) => c.status === st).length;
    const money = scoped.filter((c) => this.canReadClientMoney(u, c.id) && typeof c.retainerAmount === "number");
    return {
      rosterTotal: scoped.length,
      setupPending: count("SETUP_PENDING"), onboarding: count("ONBOARDING"),
      active: count("ACTIVE"), paused: count("PAUSED"),
      offboarding: count("OFFBOARDING"), archived: count("ARCHIVED"),
      churned: count("CHURNED"),
      retainerTotal: money.length ? money.reduce((sum, c) => sum + (c.retainerAmount as number), 0) : null,
      currency: money[0]?.currency ?? null,
      source: this.repo.seedKind,
    };
  }
  createClient(ctx: ActorContext, dto: CreateClientDto): Client {
    const u = this.actor(ctx);
    return this.idempotent(u, "createClient", dto.idempotencyKey, dto, () => {
      if (u.role !== "SA" && u.role !== "ADMIN") throw forbidden("Only SA/Admin create clients");
      req(dto.name, "name");
      if (dto.retainerAmount !== undefined && !this.isMoneyViewer(u)) throw forbidden("Admin cannot set money fields", "MONEY_FORBIDDEN");
      const c: Client = { id: this.repo.nextId("client"), name: dto.name, status: "SETUP_PENDING", retainerAmount: dto.retainerAmount ?? null, currency: dto.currency ?? "INR" };
      this.repo.clients.set(c.id, c);
      this.audit(u, "client.create", "client", c.id, {});
      return this.projectClient(u, c);
    });
  }
  transitionClient(ctx: ActorContext, id: string, to: ClientStatus, idempotencyKey?: string): Client {
    const u = this.actor(ctx);
    return this.idempotent(u, "transitionClient", idempotencyKey, { id, to }, () => {
      if (u.role !== "SA" && u.role !== "ADMIN") throw forbidden("Only SA/Admin change client status");
      this.requireClientScope(u, id);
      const c = this.repo.clients.get(id) as Client;
      this.transition("client", c.status, to); c.status = to;
      this.audit(u, "client.transition", "client", id, { to });
      return this.projectClient(u, c);
    });
  }
  private requireLeadAccess(u: User): void {
    if (u.role === "CLIENT") throw forbidden("Clients cannot access leads");
    if (u.role === "TEAM" && !this.hasGrant(u, "lead:manage")) throw forbidden("Team needs lead:manage grant");
  }
  listLeads(ctx: ActorContext): Lead[] {
    const u = this.actor(ctx); this.requireLeadAccess(u);
    const all = [...this.repo.leads.values()];
    const visible = u.role === "AM" ? all.filter((l) => l.ownerId === u.id) : all;
    return visible.map((l) => this.projectLead(u, l));
  }
  createLead(ctx: ActorContext, dto: CreateLeadDto): Lead {
    const u = this.actor(ctx);
    return this.idempotent(u, "createLead", dto.idempotencyKey, dto, () => {
      this.requireLeadAccess(u); req(dto.name, "name"); req(dto.company, "company");
      if (dto.estimatedValue !== undefined && !this.isMoneyViewer(u)) throw forbidden("Money fields are SA-only", "MONEY_FORBIDDEN");
      const l: Lead = { id: this.repo.nextId("lead"), name: dto.name, company: dto.company, status: "NEW", ownerId: dto.ownerId ?? (u.role === "AM" ? u.id : undefined), estimatedValue: dto.estimatedValue };
      this.repo.leads.set(l.id, l);
      this.audit(u, "lead.create", "lead", l.id, {});
      return this.projectLead(u, l);
    });
  }
  transitionLead(ctx: ActorContext, id: string, to: LeadStatus, idempotencyKey?: string): Lead {
    const u = this.actor(ctx);
    return this.idempotent(u, "transitionLead", idempotencyKey, { id, to }, () => {
      this.requireLeadAccess(u);
      const l = this.repo.leads.get(id);
      if (!l || (u.role === "AM" && l.ownerId !== u.id)) throw notFoundOpaque();
      this.transition("lead", l.status, to); l.status = to;
      this.audit(u, "lead.transition", "lead", id, { to });
      return this.projectLead(u, l);
    });
  }

  // ---------- projects / tasks / workload ----------
  listProjects(ctx: ActorContext): Project[] {
    const u = this.actor(ctx);
    return clone([...this.repo.projects.values()].filter((p) => this.canSeeClient(u, p.clientId)));
  }
  createProject(ctx: ActorContext, dto: CreateProjectDto): Project {
    const u = this.actor(ctx);
    return this.idempotent(u, "createProject", dto.idempotencyKey, dto, () => {
      if (u.role === "CLIENT" || u.role === "TEAM") throw forbidden("Only SA/Admin/AM create projects");
      this.requireClientScope(u, dto.clientId); req(dto.title, "title");
      const p: Project = { id: this.repo.nextId("project"), clientId: dto.clientId, title: dto.title, status: "PLANNED" };
      this.repo.projects.set(p.id, p);
      this.audit(u, "project.create", "project", p.id, { clientId: p.clientId });
      return clone(p);
    });
  }
  transitionProject(ctx: ActorContext, id: string, to: ProjectStatus, idempotencyKey?: string): Project {
    const u = this.actor(ctx);
    return this.idempotent(u, "transitionProject", idempotencyKey, { id, to }, () => {
      const p = this.repo.projects.get(id);
      if (!p || !this.canSeeClient(u, p.clientId)) throw notFoundOpaque();
      if (u.role === "CLIENT" || u.role === "TEAM") throw forbidden("Only SA/Admin/AM change project status");
      this.transition("project", p.status, to); p.status = to;
      this.audit(u, "project.transition", "project", id, { to });
      return clone(p);
    });
  }
  private workloadOf(userId: string): Workload {
    const user = this.repo.users.get(userId) as User;
    const open = [...this.repo.tasks.values()].filter((t) => t.assigneeId === userId && OPEN_TASK.includes(t.status));
    const allocated = open.reduce((s, t) => s + t.estimateHours, 0);
    return { userId, capacityHoursPerWeek: user.capacityHoursPerWeek, allocatedOpenHours: allocated, remainingHours: (user.capacityHoursPerWeek ?? 0) - allocated, openTaskCount: open.length };
  }
  getWorkload(ctx: ActorContext, userId: string): Workload {
    const u = this.actor(ctx);
    if (!this.repo.users.has(userId)) throw notFoundOpaque();
    if (u.role === "CLIENT") throw forbidden("Clients cannot view workload");
    if ((u.role === "TEAM" || u.role === "AM") && userId !== u.id) throw forbidden("Team/AM see own workload only");
    return this.workloadOf(userId);
  }
  private checkCapacity(assigneeId: string, addHours: number, excludeTaskId?: string): void {
    const user = this.repo.users.get(assigneeId);
    if (!user || !user.active) throw validation("Assignee does not exist or is inactive");
    if (user.role !== "TEAM" && user.role !== "AM") throw validation("Assignee must be Team or AM");
    const allocated = [...this.repo.tasks.values()]
      .filter((t) => t.assigneeId === assigneeId && t.id !== excludeTaskId && OPEN_TASK.includes(t.status))
      .reduce((s, t) => s + t.estimateHours, 0);
    if (allocated + addHours > (user.capacityHoursPerWeek ?? 0)) {
      throw conflict(`Capacity exceeded: ${allocated}+${addHours}h > ${user.capacityHoursPerWeek}h/week`, "CAPACITY_EXCEEDED");
    }
  }
  listTasks(ctx: ActorContext): Task[] {
    const u = this.actor(ctx); const all = [...this.repo.tasks.values()];
    if (u.role === "SA" || u.role === "ADMIN") return clone(all);
    if (u.role === "TEAM") return clone(all.filter((t) => t.assigneeId === u.id)); // own tasks only
    if (u.role === "CLIENT") return []; // internal tasks are never client-visible
    return clone(all.filter((t) => this.canSeeClient(u, t.clientId))); // AM assigned only
  }
  getTask(ctx: ActorContext, id: string): Task {
    const u = this.actor(ctx); const t = this.repo.tasks.get(id);
    const visible = t && u.role !== "CLIENT" && (u.role === "SA" || u.role === "ADMIN" ||
      (u.role === "TEAM" ? t.assigneeId === u.id : this.canSeeClient(u, t.clientId)));
    if (!visible) throw notFoundOpaque();
    return clone(t);
  }
  createTask(ctx: ActorContext, dto: CreateTaskDto): Task {
    const u = this.actor(ctx);
    return this.idempotent(u, "createTask", dto.idempotencyKey, dto, () => {
      if (u.role === "CLIENT") throw forbidden("Clients cannot create tasks");
      const p = this.repo.projects.get(dto.projectId);
      if (!p || !this.canSeeClient(u, p.clientId)) throw notFoundOpaque();
      const briefProblems = validateTaskBrief(dto);
      if (briefProblems.length) throw validation(briefProblems.join("; "), "TASK_BRIEF");
      const estimate = dto.estimateHours ?? 1;
      if (!(estimate > 0)) throw validation("estimateHours must be > 0");
      const assigneeId = dto.assigneeId ?? (u.role === "TEAM" ? u.id : undefined);
      if (u.role === "TEAM" && assigneeId !== u.id) throw forbidden("Team can only create own tasks");
      if (assigneeId) {
        this.checkCapacity(assigneeId, estimate);
        const assignee = this.repo.users.get(assigneeId) as User;
        const craftCheck = checkCraftAssignment({
          module: dto.module as WorkModule,
          assigneeCrafts: memberCraftTypes(assignee),
          overrideReason: dto.craftOverrideReason,
        });
        if (!craftCheck.ok) throw validation(craftCheck.reason, "CROSS_CRAFT");
      }
      const depProblems = dependencyProblems(dto.dependsOnTaskIds ?? [],
        new Map([...this.repo.tasks.values()].map((x) => [x.id, x.status])));
      // Unknown dependency = refuse; unfinished dependency is fine at
      // creation, it gates START (transition to IN_PROGRESS) instead.
      const unknownDeps = depProblems.filter((x) => x.includes("does not exist"));
      if (unknownDeps.length) throw validation(unknownDeps.join("; "), "DEPENDENCY");
      const t: Task = {
        id: this.repo.nextId("task"), projectId: p.id, clientId: p.clientId, title: dto.title,
        assigneeId, status: "TODO", estimateHours: estimate, dueAt: dto.dueAt,
        brief: dto.brief.trim(), priority: dto.priority, module: dto.module,
        dependsOnTaskIds: dto.dependsOnTaskIds ?? [],
        craftOverrideReason: dto.craftOverrideReason,
      };
      this.repo.tasks.set(t.id, t);
      this.audit(u, "task.create", "task", t.id, { clientId: t.clientId, assigneeId });
      return clone(t);
    });
  }
  assignTask(ctx: ActorContext, taskId: string, assigneeId: string, idempotencyKey?: string, craftOverrideReason?: string): Task {
    const u = this.actor(ctx);
    return this.idempotent(u, "assignTask", idempotencyKey, { taskId, assigneeId }, () => {
      const t = this.repo.tasks.get(taskId);
      if (!t || !this.canSeeClient(u, t.clientId)) throw notFoundOpaque();
      // F-171: AM does NOT assign/reassign delivery tasks (SA/Admin or explicit grant only).
      const allowed = u.role === "SA" || u.role === "ADMIN" || this.hasGrant(u, "task:assign", t.clientId);
      if (!allowed) throw forbidden("Not allowed to assign tasks");
      if (t.status === "DONE" || t.status === "CANCELLED") throw conflict("Cannot assign a finished task", "INVALID_TRANSITION");
      this.checkCapacity(assigneeId, t.estimateHours, t.id);
      if (t.module) {
        const assignee = this.repo.users.get(assigneeId) as User;
        const craftCheck = checkCraftAssignment({
          module: t.module as WorkModule,
          assigneeCrafts: memberCraftTypes(assignee),
          overrideReason: craftOverrideReason,
        });
        if (!craftCheck.ok) throw validation(craftCheck.reason, "CROSS_CRAFT");
        if (craftCheck.override) t.craftOverrideReason = craftOverrideReason;
      }
      t.assigneeId = assigneeId;
      this.audit(u, "task.assign", "task", t.id, { assigneeId });
      return clone(t);
    });
  }
  transitionTask(ctx: ActorContext, id: string, to: TaskStatus, idempotencyKey?: string, blockedReason?: string): Task {
    const u = this.actor(ctx);
    return this.idempotent(u, "transitionTask", idempotencyKey, { id, to }, () => {
      const t = this.getTask(ctx, id); // isolation check (opaque)
      if (u.role === "CLIENT") throw forbidden("Clients cannot change task status");
      const stored = this.repo.tasks.get(id) as Task;
      const blockedProblems = validateBlockedTransition(to, blockedReason);
      if (blockedProblems.length) throw validation(blockedProblems.join("; "), "BLOCKED_REASON");
      if (to === "IN_PROGRESS") {
        const depProblems = dependencyProblems(stored.dependsOnTaskIds ?? [],
          new Map([...this.repo.tasks.values()].map((x) => [x.id, x.status])));
        if (depProblems.length) throw conflict(depProblems.join("; "), "DEPENDENCY_NOT_DONE");
      }
      this.transition("task", stored.status, to); stored.status = to;
      stored.blockedReason = to === "BLOCKED" ? blockedReason?.trim() : undefined;
      this.audit(u, "task.transition", "task", id, { from: t.status, to });
      return clone(stored);
    });
  }

  // ---------- approvals ----------
  private approvalVisible(u: User, a: Approval): boolean {
    if (u.role === "SA" || u.role === "ADMIN") return true;
    if (u.role === "TEAM") return a.makerId === u.id || this.hasGrant(u, "approval:decide", a.clientId);
    return this.canSeeClient(u, a.clientId);
  }
  listApprovals(ctx: ActorContext): Approval[] {
    const u = this.actor(ctx);
    return clone([...this.repo.approvals.values()].filter((a) => this.approvalVisible(u, a)));
  }
  createApproval(ctx: ActorContext, dto: CreateApprovalDto): Approval {
    const u = this.actor(ctx);
    return this.idempotent(u, "createApproval", dto.idempotencyKey, dto, () => {
      if (u.role === "CLIENT") throw forbidden("Clients cannot create approvals");
      this.requireClientScope(u, dto.clientId); req(dto.title, "title");
      if (dto.artefactSha256 !== undefined && !/^[0-9a-f]{64}$/i.test(dto.artefactSha256)) {
        throw validation("artefactSha256 must be 64 hex chars binding the exact submitted bytes", "HASH");
      }
      const a: Approval = {
        id: this.repo.nextId("approval"), clientId: dto.clientId, subjectType: dto.subjectType,
        subjectId: dto.subjectId, title: dto.title, makerId: u.id, status: "PENDING", version: 1, revision: 1, artefactSha256: dto.artefactSha256?.toLowerCase(),
      };
      this.repo.approvals.set(a.id, a);
      this.audit(u, "approval.create", "approval", a.id, { clientId: a.clientId, version: 1 });
      return clone(a);
    });
  }
  submitApprovalVersion(ctx: ActorContext, id: string, idempotencyKey?: string): Approval {
    const u = this.actor(ctx);
    return this.idempotent(u, "submitApprovalVersion", idempotencyKey, { id }, () => {
      const a = this.repo.approvals.get(id);
      if (!a || !this.approvalVisible(u, a)) throw notFoundOpaque();
      if (a.makerId !== u.id && u.role !== "SA") throw forbidden("Only the maker submits a new version");
      if (a.status === "APPROVED" || a.status === "CANCELLED") throw conflict(`Cannot resubmit a ${a.status} approval`, "INVALID_TRANSITION");
      a.version += 1; a.revision += 1; a.status = "PENDING"; a.decidedBy = undefined; a.decidedAt = undefined; a.decisionNote = undefined;
      this.audit(u, "approval.new_version", "approval", id, { version: a.version });
      return clone(a);
    });
  }
  decideApproval(ctx: ActorContext, id: string, dto: DecideApprovalDto): Approval {
    const u = this.actor(ctx);
    return this.idempotent(u, "decideApproval", dto.idempotencyKey, { id, ...dto }, () => {
      const a = this.repo.approvals.get(id);
      if (!a || !this.approvalVisible(u, a)) throw notFoundOpaque();
      if (a.makerId === u.id) throw forbidden("Approver cannot be the maker", "SELF_APPROVAL");
      const allowed = u.role === "SA" || u.role === "ADMIN" ||
        (u.role === "AM" && this.canSeeClient(u, a.clientId)) ||
        (u.role === "CLIENT" && u.clientId === a.clientId) ||
        this.hasGrant(u, "approval:decide", a.clientId);
      if (!allowed) throw forbidden("Not an approver for this approval");
      if (u.role === "CLIENT" && !canClientDecide(u.contactType)) {
        throw forbidden("Only OWNER/APPROVER client contacts may decide approvals", "CONTACT_TYPE");
      }
      if (!["APPROVED", "CHANGES_REQUESTED", "REJECTED"].includes(dto.decision)) {
        throw validation("decision must be APPROVED, CHANGES_REQUESTED or REJECTED", "INVALID_DECISION");
      }
      if (a.status !== "PENDING") throw conflict(`Approval is ${a.status}, not PENDING`, "INVALID_TRANSITION");
      if (dto.expectedVersion !== a.version || dto.expectedRevision !== a.revision) {
        throw conflict(`Stale version: expected v${dto.expectedVersion}/r${dto.expectedRevision}, current v${a.version}/r${a.revision}`, "STALE_VERSION");
      }
      const noteProblems = validateDecisionNote(dto.decision, dto.decisionNote);
      if (noteProblems.length) throw validation(noteProblems.join("; "), "DECISION_NOTE");
      a.status = dto.decision; a.decidedBy = u.id; a.decidedAt = this.now().toISOString(); a.decisionNote = dto.decisionNote?.trim(); a.revision += 1;
      this.audit(u, "approval.decide", "approval", id, { decision: dto.decision, version: a.version });
      return clone(a);
    });
  }

  /** Maker outcome return (B-03): outcome + change note for the exact
   *  version, readable by maker/decider/SA/Admin only (opaque otherwise). */
  getApprovalOutcome(ctx: ActorContext, id: string): MakerOutcome {
    const u = this.actor(ctx);
    const a = this.repo.approvals.get(id);
    if (!a || !canReadMakerOutcome({ id: u.id, role: u.role }, a)) throw notFoundOpaque();
    return makerOutcome(a);
  }

  // ---------- tickets + SLA ----------
  private ticketView(t: Ticket): TicketView {
    const nowMs = this.now().getTime();
    const open = t.status !== "RESOLVED" && t.status !== "CLOSED";
    return {
      ...clone(t),
      sla: {
        responseDueAt: t.firstResponseDueAt, resolutionDueAt: t.resolutionDueAt,
        responseBreached: t.firstRespondedAt
          ? new Date(t.firstRespondedAt).getTime() > new Date(t.firstResponseDueAt).getTime()
          : nowMs > new Date(t.firstResponseDueAt).getTime(),
        resolutionBreached: t.resolvedAt
          ? new Date(t.resolvedAt).getTime() > new Date(t.resolutionDueAt).getTime()
          : open && nowMs > new Date(t.resolutionDueAt).getTime(),
      },
    };
  }
  private ticketVisible(u: User, t: Ticket): boolean {
    // B-12: the routed fixer can open their ticket even without a client
    // assignment; everyone else keeps client-scope visibility.
    return this.canSeeClient(u, t.clientId) ||
      (u.role === "TEAM" && t.assigneeId === u.id);
  }
  listTickets(ctx: ActorContext): TicketView[] {
    const u = this.actor(ctx);
    return [...this.repo.tickets.values()].filter((t) => this.ticketVisible(u, t)).map((t) => this.ticketView(t));
  }
  getTicket(ctx: ActorContext, id: string): TicketView {
    const u = this.actor(ctx); const t = this.repo.tickets.get(id);
    if (!t || !this.ticketVisible(u, t)) throw notFoundOpaque();
    return this.ticketView(t);
  }
  createTicket(ctx: ActorContext, dto: CreateTicketDto): TicketView {
    const u = this.actor(ctx);
    return this.idempotent(u, "createTicket", dto.idempotencyKey, dto, () => {
      this.requireClientScope(u, dto.clientId); req(dto.title, "title");
      let routedCraft: string;
      try { routedCraft = routeTicketCategory(dto.category); }
      catch (e) { throw validation((e as Error).message, "TICKET_CATEGORY"); }
      const sla = SLA_HOURS[dto.priority];
      if (!sla) throw validation("priority must be P1..P4");
      const t0 = this.now();
      const t: Ticket = {
        id: this.repo.nextId("ticket"), clientId: dto.clientId, title: dto.title, priority: dto.priority,
        status: "OPEN", createdAt: t0.toISOString(),
        firstResponseDueAt: new Date(t0.getTime() + sla.response * 3600_000).toISOString(),
        resolutionDueAt: new Date(t0.getTime() + sla.resolution * 3600_000).toISOString(),
        description: dto.description, category: dto.category, routedCraft,
        assigneeId: dto.assigneeId,
      };
      this.repo.tickets.set(t.id, t);
      this.audit(u, "ticket.create", "ticket", t.id, { clientId: t.clientId, priority: t.priority, category: t.category, routedCraft });
      return this.ticketView(t);
    });
  }
  transitionTicket(ctx: ActorContext, id: string, to: TicketStatus, idempotencyKey?: string): TicketView {
    const u = this.actor(ctx);
    return this.idempotent(u, "transitionTicket", idempotencyKey, { id, to }, () => {
      const t = this.repo.tickets.get(id);
      if (!t || !this.ticketVisible(u, t)) throw notFoundOpaque();
      if (u.role === "CLIENT" && to !== "CLOSED") throw forbidden("Clients cannot move ticket workflow");
      this.transition("ticket", t.status, to); t.status = to;
      if (to === "RESOLVED") t.resolvedAt = this.now().toISOString();
      if (to === "IN_PROGRESS") t.resolvedAt = undefined;
      this.audit(u, "ticket.transition", "ticket", id, { to });
      return this.ticketView(t);
    });
  }
  listTicketMessages(ctx: ActorContext, ticketId: string): TicketMessage[] {
    const u = this.actor(ctx); const t = this.repo.tickets.get(ticketId);
    if (!t || !this.ticketVisible(u, t)) throw notFoundOpaque();
    return clone([...this.repo.ticketMessages.values()]
      .filter((m) => m.ticketId === ticketId && !(u.role === "CLIENT" && m.internal)));
  }
  addTicketMessage(ctx: ActorContext, ticketId: string, dto: AddMessageDto): TicketMessage {
    const u = this.actor(ctx);
    return this.idempotent(u, "addTicketMessage", dto.idempotencyKey, { ticketId, ...dto }, () => {
      const t = this.repo.tickets.get(ticketId);
      if (!t || !this.ticketVisible(u, t)) throw notFoundOpaque();
      req(dto.body, "body");
      if (dto.internal && u.role === "CLIENT") throw forbidden("Clients cannot post internal messages");
      if (t.status === "CLOSED") throw conflict("Ticket is CLOSED", "INVALID_TRANSITION");
      const m: TicketMessage = {
        id: this.repo.nextId("msg"), ticketId, authorId: u.id, body: dto.body,
        internal: dto.internal ?? false, createdAt: this.now().toISOString(),
      };
      this.repo.ticketMessages.set(m.id, m);
      if (u.role !== "CLIENT" && !m.internal && !t.firstRespondedAt) t.firstRespondedAt = m.createdAt;
      this.audit(u, "ticket.message", "ticket", ticketId, { internal: m.internal });
      return clone(m);
    });
  }

  // ---------- reports + publish gate ----------
  private reportVisible(u: User, r: Report): boolean {
    if (u.role === "ADMIN") return false; // Admin has no Reports section/material
    if (u.role === "CLIENT") return u.clientId === r.clientId && r.status === "PUBLISHED"; // draft invisible
    if (u.role === "TEAM") return r.makerId === u.id || this.assignedClientIds(u).has(r.clientId);
    return this.canSeeClient(u, r.clientId);
  }
  listReports(ctx: ActorContext): Report[] {
    const u = this.actor(ctx);
    return clone([...this.repo.reports.values()].filter((r) => this.reportVisible(u, r)));
  }
  getReport(ctx: ActorContext, id: string): Report {
    const u = this.actor(ctx); const r = this.repo.reports.get(id);
    if (!r || !this.reportVisible(u, r)) throw notFoundOpaque(); // draft == nonexistent for clients
    return clone(r);
  }
  createReport(ctx: ActorContext, dto: CreateReportDto): Report {
    const u = this.actor(ctx);
    return this.idempotent(u, "createReport", dto.idempotencyKey, dto, () => {
      if (u.role === "CLIENT" || u.role === "ADMIN") throw forbidden("Clients/Admin cannot create reports");
      this.requireClientScope(u, dto.clientId); req(dto.title, "title");
      const r: Report = {
        id: this.repo.nextId("report"), clientId: dto.clientId, title: dto.title, status: "DRAFT",
        makerId: u.id, sections: dto.sections ?? {}, verdict: dto.verdict, badNews: dto.badNews,
        version: 1, revision: 1,
      };
      this.repo.reports.set(r.id, r);
      this.audit(u, "report.create", "report", r.id, { clientId: r.clientId });
      return clone(r);
    });
  }
  updateReport(ctx: ActorContext, id: string, dto: UpdateReportDto): Report {
    const u = this.actor(ctx);
    return this.idempotent(u, "updateReport", dto.idempotencyKey, { id, ...dto }, () => {
      const r = this.repo.reports.get(id);
      if (!r || !this.reportVisible(u, r)) throw notFoundOpaque();
      if (u.role === "CLIENT") throw forbidden("Clients cannot edit reports");
      if (r.makerId !== u.id && u.role !== "SA" && u.role !== "ADMIN" && !(u.role === "AM" && this.canSeeClient(u, r.clientId))) {
        throw forbidden("Only maker/SA/Admin/assigned AM edit this report");
      }
      if (r.status === "PUBLISHED" || r.status === "ARCHIVED") throw conflict(`Cannot edit a ${r.status} report`, "INVALID_TRANSITION");
      if (dto.expectedRevision !== undefined && dto.expectedRevision !== r.revision) {
        throw conflict("Stale revision", "STALE_VERSION");
      }
      if (dto.sections) r.sections = { ...r.sections, ...dto.sections };
      if (dto.verdict !== undefined) r.verdict = dto.verdict;
      if (dto.badNews !== undefined) r.badNews = dto.badNews;
      r.version += 1; r.revision += 1;
      if (r.status === "APPROVED") r.status = "DRAFT"; // edit invalidates approval (approvedVersion now stale)
      this.audit(u, "report.update", "report", id, { version: r.version });
      return clone(r);
    });
  }
  submitReport(ctx: ActorContext, id: string, idempotencyKey?: string): Report {
    const u = this.actor(ctx);
    return this.idempotent(u, "submitReport", idempotencyKey, { id }, () => {
      const r = this.repo.reports.get(id);
      if (!r || !this.reportVisible(u, r)) throw notFoundOpaque();
      if (u.role === "CLIENT") throw forbidden("Clients cannot submit reports");
      if (r.status !== "DRAFT") throw conflict(`Report is ${r.status}, not DRAFT`, "INVALID_TRANSITION");
      r.status = "IN_REVIEW"; r.revision += 1;
      this.audit(u, "report.submit", "report", id, { version: r.version });
      return clone(r);
    });
  }
  approveReport(ctx: ActorContext, id: string, expectedVersion: number, idempotencyKey?: string): Report {
    const u = this.actor(ctx);
    return this.idempotent(u, "approveReport", idempotencyKey, { id, expectedVersion }, () => {
      const r = this.repo.reports.get(id);
      if (!r || !this.reportVisible(u, r)) throw notFoundOpaque();
      if (r.makerId === u.id) throw forbidden("Approver cannot be the maker", "SELF_APPROVAL");
      const allowed = u.role === "SA" ||
        (u.role === "AM" && this.canSeeClient(u, r.clientId)) || this.hasGrant(u, "approval:decide", r.clientId);
      if (!allowed) throw forbidden("Not a report approver");
      if (r.status !== "IN_REVIEW") throw conflict(`Report is ${r.status}, not IN_REVIEW`, "INVALID_TRANSITION");
      if (expectedVersion !== r.version) throw conflict("Stale report version", "STALE_VERSION");
      r.status = "APPROVED"; r.approvedVersion = r.version; r.approvedBy = u.id; r.revision += 1;
      this.audit(u, "report.approve", "report", id, { version: r.version });
      return clone(r);
    });
  }
  /** Publish gate: APPROVED + approvedVersion==version + all six sections + verdict + bad-news. */
  publishReport(ctx: ActorContext, id: string, idempotencyKey?: string): Report {
    const u = this.actor(ctx);
    return this.idempotent(u, "publishReport", idempotencyKey, { id }, () => {
      const r = this.repo.reports.get(id);
      if (!r || !this.reportVisible(u, r)) throw notFoundOpaque();
      if (r.makerId === u.id) throw forbidden("Publisher cannot be the maker", "SELF_PUBLISH");
      const allowed = u.role === "SA" ||
        (u.role === "AM" && this.canSeeClient(u, r.clientId)) || this.hasGrant(u, "report:publish", r.clientId);
      if (!allowed) throw forbidden("Not allowed to publish reports");
      const missing = REPORT_SECTIONS.filter((s) => !r.sections[s]?.trim());
      if (!r.verdict?.trim()) missing.push("verdict" as never);
      if (!r.badNews?.trim()) missing.push("badNews" as never);
      if (missing.length) throw validation(`Publish gate: missing ${missing.join(", ")}`, "PUBLISH_GATE");
      if (r.status !== "APPROVED" || r.approvedVersion !== r.version) {
        throw conflict("Publish gate: report must be APPROVED at its current version", "PUBLISH_GATE");
      }
      r.status = "PUBLISHED"; r.publishedAt = this.now().toISOString(); r.revision += 1;
      this.audit(u, "report.publish", "report", id, { version: r.version });
      return clone(r);
    });
  }

  // ---------- files / agreements / settings / audit ----------
  listFiles(ctx: ActorContext): FileMeta[] {
    const u = this.actor(ctx);
    return clone([...this.repo.files.values()].filter((f) =>
      this.canSeeClient(u, f.clientId) && !(u.role === "CLIENT" && f.visibility === "INTERNAL")));
  }
  createFile(ctx: ActorContext, dto: CreateFileDto): FileMeta {
    const u = this.actor(ctx);
    return this.idempotent(u, "createFile", dto.idempotencyKey, dto, () => {
      if (u.role === "CLIENT") throw forbidden("Clients cannot upload file metadata here");
      this.requireClientScope(u, dto.clientId); req(dto.name, "name");
      if (!(dto.sizeBytes >= 0)) throw validation("sizeBytes must be >= 0");
      const f: FileMeta = { id: this.repo.nextId("file"), clientId: dto.clientId, name: dto.name, mime: dto.mime, sizeBytes: dto.sizeBytes, visibility: dto.visibility, uploadedBy: u.id };
      this.repo.files.set(f.id, f);
      this.audit(u, "file.create", "file", f.id, { clientId: f.clientId, visibility: f.visibility });
      return clone(f);
    });
  }
  listAgreements(ctx: ActorContext): Agreement[] {
    const u = this.actor(ctx);
    return [...this.repo.agreements.values()].filter((a) => this.canSeeClient(u, a.clientId))
      .map((a) => this.projectAgreement(u, a));
  }
  createAgreement(ctx: ActorContext, dto: CreateAgreementDto): Agreement {
    const u = this.actor(ctx);
    return this.idempotent(u, "createAgreement", dto.idempotencyKey, dto, () => {
      if (u.role === "CLIENT" || u.role === "TEAM") throw forbidden("Only SA/Admin/AM create agreements");
      this.requireClientScope(u, dto.clientId); req(dto.title, "title");
      if (dto.amount !== undefined && !this.isMoneyViewer(u)) throw forbidden("Money fields are SA-only", "MONEY_FORBIDDEN");
      const a: Agreement = { id: this.repo.nextId("agreement"), clientId: dto.clientId, title: dto.title, status: "DRAFT", amount: dto.amount };
      this.repo.agreements.set(a.id, a);
      this.audit(u, "agreement.create", "agreement", a.id, { clientId: a.clientId });
      return this.projectAgreement(u, a);
    });
  }
  transitionAgreement(ctx: ActorContext, id: string, to: AgreementStatus, idempotencyKey?: string): Agreement {
    const u = this.actor(ctx);
    return this.idempotent(u, "transitionAgreement", idempotencyKey, { id, to }, () => {
      const a = this.repo.agreements.get(id);
      if (!a || !this.canSeeClient(u, a.clientId)) throw notFoundOpaque();
      if (u.role === "CLIENT" || u.role === "TEAM") throw forbidden("Only SA/Admin/AM move agreements");
      this.transition("agreement", a.status, to); a.status = to;
      if (to === "SIGNED") a.signedAt = this.now().toISOString();
      this.audit(u, "agreement.transition", "agreement", id, { to });
      return this.projectAgreement(u, a);
    });
  }
  getSettings(ctx: ActorContext): Setting[] {
    const u = this.actor(ctx);
    if (u.role === "CLIENT" || u.role === "TEAM") throw forbidden("Settings are SA/Admin/AM only");
    return clone([...this.repo.settings.values()]);
  }
  updateSetting(ctx: ActorContext, dto: UpdateSettingDto): Setting {
    const u = this.actor(ctx);
    return this.idempotent(u, "updateSetting", dto.idempotencyKey, dto, () => {
      if (u.role !== "SA" && !this.hasGrant(u, "settings:write")) throw forbidden("Settings write is SA-only (or settings:write grant)");
      req(dto.key, "key");
      const s: Setting = { key: dto.key, value: dto.value, updatedBy: u.id, updatedAt: this.now().toISOString() };
      this.repo.settings.set(dto.key, s);
      this.audit(u, "settings.update", "setting", dto.key, {});
      return clone(s);
    });
  }
  listAudit(ctx: ActorContext): AuditEvent[] {
    const u = this.actor(ctx);
    if (u.role !== "SA") throw forbidden("Audit log is Super Admin only");
    return clone(this.repo.audit);
  }
}
