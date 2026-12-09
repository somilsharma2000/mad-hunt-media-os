// R25 One Truth — canonical DB-backed domain surface for clients,
// home summary and tickets (audit D-01/D-02). These are the routes the
// web UI actually calls (GET /domain/clients, /:id, POST
// /domain/tickets); they now read/write the SAME Tenant/Ticket rows
// as /workflows/*, scoped by the guard-derived DB actor (UUID +
// accessibleTenantIds from ClientAssignment), so AM/Team/Client real
// actors work instead of being forbidden/empty against a seed roster.
//
// No seed fallback: without a configured DB this fails closed
// (503 unavailable via errors.mapInfraError) rather than serving
// in-memory roster rows as if they were truth. The evidenced roster
// enters the DB only through seedRosterTenants() (SA-only, idempotent,
// SETUP_PENDING, zero money, evidence labels preserved, Sina HOLD
// stays setup-pending/unverified).
//
// R26: the remaining entities (users/grants-read/assignments/
// workload/leads/projects/tasks/approvals/reports/files-read/
// agreements/settings/audit) are DB-backed below or fail closed
// NOT_CONNECTED where schema/DTO cannot represent them without
// invention. The in-memory engine is no longer runtime truth.
import { CLIENT_TRANSITIONS } from "@agency-os/shared";
import type {
  Approval as DbApproval, Contract as DbContract, Lead as DbLead,
  Project as DbProject, Report as DbReport, Task as DbTask,
  Tenant, Ticket, User as DbUser,
} from "@agency-os/db";
import { checkCraftAssignment, validateBlockedTransition, validateTaskBrief } from "../work/work-fabric";
import type { WorkModule } from "../work/craft-registry";
import { DbContentWorkflowService } from "./db-content-workflow.service";
import { DbLifecycleFinanceService } from "./db-lifecycle-finance.service";
import { DomainError, unavailable } from "./errors";
import { assertAuthz, decideAuthz, isAgencyWide, STAFF_READABLE_SETTING_KEYS, type CanonicalActor } from "./authz";
import { conflict, forbidden, notFoundOpaque, validation } from "./errors";
import { WorkflowRepository, type WorkflowActor, type WorkflowTx } from "./db-workflow-repository";
import {
  applyClientOffboardingSweep, assertClientNotFrozen, assertOffboardingActor,
  clientDataExportSlot, isOffboardingTarget, sweepRevocationTotal,
} from "./client-offboarding";
import { ROSTER_SEED } from "./repository";
import { rejectChurnPayload, requireChurnRecord } from "./churn-taxonomy";
import { identifiableDataProblems } from "../craft/identifiable-data";
import {
  REPORT_SECTIONS,
  type Agreement, type AgreementStatus, type Approval, type ApprovalStatus,
  type Assignment, type AuditEvent, type Client, type ClientStatus,
  type FileMeta, type Grant, type HomeSummary, type Lead, type LeadStatus,
  type Project, type ProjectStatus, type Report, type ReportSection,
  type ReportStatus, type Role, type Setting, type Task, type TaskStatus,
  type TicketMessage, type TicketPriority, type TicketStatus, type TicketView,
  type User, type Workload,
} from "./types";

const OPEN_TASK_STATUSES: string[] = ["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED"];
const POWER_MODULES: string[] = [
  "SEO", "DESIGN", "SHOOT", "CONTENT", "ADS", "WEBSITE", "BRANDING",
  "CRM", "PROJECTS", "FINANCE", "APPROVALS", "REPORTS", "TICKETS",
];

export type { CanonicalActor };

const SLA_HOURS: Record<TicketPriority, { response: number; resolution: number }> = {
  P1: { response: 1, resolution: 4 }, P2: { response: 4, resolution: 24 },
  P3: { response: 8, resolution: 72 }, P4: { response: 24, resolution: 120 },
};
const TICKET_FLOW: Record<string, string[]> = {
  OPEN: ["IN_PROGRESS", "WAITING_CLIENT", "RESOLVED"],
  IN_PROGRESS: ["WAITING_CLIENT", "RESOLVED"],
  WAITING_CLIENT: ["IN_PROGRESS", "RESOLVED"],
  RESOLVED: ["CLOSED", "IN_PROGRESS"],
  CLOSED: [],
};
const dbTicketStatus = (s: TicketStatus): string =>
  s === "WAITING_CLIENT" ? "WAITING_ON_CLIENT" : s;
const wireTicketStatus = (s: string): TicketStatus =>
  (s === "WAITING_ON_CLIENT" ? "WAITING_CLIENT" : s) as TicketStatus;

export class CanonicalDomainService {
  constructor(
    private readonly repo: WorkflowRepository = new WorkflowRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---- scope helpers ----
  /** Tenants this actor may enumerate. Agency-wide = all rows;
   *  AM/Team/Client = exactly their guard-derived tenant ids. */
  private scopedTenantIds(actor: CanonicalActor): string[] | null {
    if (isAgencyWide(actor)) return null;
    if (actor.role === "CLIENT") return actor.tenantId ? [actor.tenantId] : [];
    return [...(actor.accessibleTenantIds ?? [])];
  }
  private async loadTenants(actor: CanonicalActor): Promise<Tenant[]> {
    // R40-A E2: client-record enumeration is assigned-only for
    // AM/Team (absent assigned list = none, fail closed); merged
    // scopedTenantIds (incl. break-glass) stays for scoped work.
    const ids = isAgencyWide(actor) ? null
      : actor.role === "CLIENT" ? (actor.tenantId ? [actor.tenantId] : [])
      : [...(actor.assignedTenantIds ?? [])]
        .filter((id) => decideAuthz(actor, "client:read", id).allow);
    if (ids === null)
      return this.repo.runner.agency((tx) => this.repo.listTenants(tx));
    const out: Tenant[] = [];
    for (const id of ids) {
      const t = await this.repo.runner.scoped(id, (tx) => this.repo.findTenant(tx, id));
      if (t) out.push(t);
    }
    return out;
  }
  private async loadTenant(actor: CanonicalActor, tenantId: string): Promise<Tenant> {
    assertAuthz(actor, "client:read", tenantId);
    const t = await this.repo.runner.scoped(tenantId, (tx) =>
      this.repo.findTenant(tx, tenantId));
    if (!t) throw notFoundOpaque();
    return t;
  }
  /** Active-retainer total per tenant (rupees), only computed for
   *  actors allowed money on that tenant; absent = null, never 0. */
  private async retainerTotals(
    actor: CanonicalActor, tenants: Tenant[],
  ): Promise<Map<string, number>> {
    const moneyIds = tenants
      .filter((t) => decideAuthz(actor, "money:read", t.id).allow)
      .map((t) => t.id);
    const totals = new Map<string, number>();
    if (moneyIds.length === 0) return totals;
    const rows = isAgencyWide(actor)
      ? await this.repo.runner.agency((tx) => this.repo.listActiveRetainers(tx, moneyIds))
      : (await Promise.all(moneyIds.map((id) =>
          this.repo.runner.scoped(id, (tx) => this.repo.listActiveRetainers(tx, [id]))))).flat();
    for (const r of rows)
      totals.set(r.tenantId, (totals.get(r.tenantId) ?? 0) + r.amountPaise / 100);
    return totals;
  }
  private projectClient(
    actor: CanonicalActor, t: Tenant, totals: Map<string, number>,
  ): Client {
    const base: Client = {
      id: t.id, name: t.brandName, status: t.status as ClientStatus,
      currency: t.currency,
      relationshipKind: t.relationshipKind as Client["relationshipKind"],
      evidenceKind: t.evidenceKind as Client["evidenceKind"],
      // R38-B (C-11): churn columns (cast until prisma regen in-tree).
      ...((t as { churnReason?: string | null }).churnReason
        ? { churnReason: (t as { churnReason?: string }).churnReason,
            churnNote: (t as { churnNote?: string | null }).churnNote ?? null }
        : {}),
    };
    // List/detail money projection: SA only (AM uses the money
    // endpoint; Admin/Team/Client never see it here).
    if (actor.role === "SUPER_ADMIN")
      base.retainerAmount = totals.get(t.id) ?? null;
    return base;
  }

  // ---- clients ----
  async listClients(actor: CanonicalActor): Promise<Client[]> {
    const tenants = await this.loadTenants(actor);
    const totals = actor.role === "SUPER_ADMIN"
      ? await this.retainerTotals(actor, tenants) : new Map<string, number>();
    return tenants.map((t) => this.projectClient(actor, t, totals));
  }
  async getClient(actor: CanonicalActor, tenantId: string): Promise<Client> {
    const t = await this.loadTenant(actor, tenantId);
    const totals = actor.role === "SUPER_ADMIN"
      ? await this.retainerTotals(actor, [t]) : new Map<string, number>();
    return this.projectClient(actor, t, totals);
  }
  async getClientMoney(
    actor: CanonicalActor, tenantId: string,
  ): Promise<{ clientId: string; retainerAmount: number | null; currency: string }> {
    // Scope first (opaque), then money law: in-scope Admin/Team get an
    // honest 403, out-of-scope probing gets identical 404.
    const t = await this.loadTenant(actor, tenantId);
    const d = decideAuthz(actor, "money:read", tenantId);
    if (!d.allow) throw forbidden(d.reason, "MONEY_FORBIDDEN");
    const totals = await this.retainerTotals(actor, [t]);
    return { clientId: t.id, retainerAmount: totals.get(t.id) ?? null, currency: t.currency };
  }
  async getHomeSummary(actor: CanonicalActor): Promise<HomeSummary> {
    const tenants = await this.loadTenants(actor);
    const count = (st: string) => tenants.filter((t) => t.status === st).length;
    const totals = await this.retainerTotals(actor, tenants);
    const money = [...totals.values()];
    return {
      rosterTotal: tenants.length,
      setupPending: count("SETUP_PENDING"), onboarding: count("ONBOARDING"),
      active: count("ACTIVE"), paused: count("PAUSED"),
      offboarding: count("OFFBOARDING"), archived: count("ARCHIVED"),
      churned: count("CHURNED"),
      retainerTotal: money.length ? money.reduce((s, v) => s + v, 0) : null,
      currency: money.length ? (tenants[0]?.currency ?? "INR") : null,
      source: "DB_CANONICAL",
    };
  }
  async createClient(
    actor: CanonicalActor,
    dto: { name: string; retainerAmount?: number; currency?: string; idempotencyKey?: string },
  ): Promise<Client> {
    assertAuthz(actor, "client:create");
    if (dto.retainerAmount !== undefined)
      throw validation(
        "retainerAmount is not set at client creation — create a retainer via workflows (money truth lives there)",
        "MONEY_FIELD",
      );
    const dedupeKey = dto.idempotencyKey
      ? `domain:client:create:${actor.id}:${dto.idempotencyKey}` : null;
    const tenant = await this.repo.runner.agency(async (tx) => {
      if (dedupeKey) {
        const prior = await this.repo.findOutboxByDedupe(tx, dedupeKey);
        const priorId = (prior?.payload as { tenantId?: string } | null)?.tenantId;
        if (priorId) {
          const existing = await this.repo.findTenant(tx, priorId);
          if (existing) return existing;
        }
      }
      const created = await this.repo.createTenant(tx, {
        legalName: dto.name, brandName: dto.name,
        currency: dto.currency ?? "INR", status: "SETUP_PENDING",
      });
      await this.repo.appendAudit(tx, actor as never, "client.create", {
        tenantId: created.id, targetType: "Tenant", targetId: created.id,
      });
      if (dedupeKey)
        await this.repo.enqueueOutboxDeduped(tx, {
          tenantId: created.id, aggregateType: "Tenant", aggregateId: created.id,
          eventType: "DOMAIN_CLIENT_CREATED", dedupeKey,
          payload: { tenantId: created.id } as never,
          status: "PENDING", availableAt: this.now(),
        });
      return created;
    });
    return this.projectClient(actor, tenant, new Map());
  }
  async transitionClient(
    actor: CanonicalActor, tenantId: string, to: ClientStatus,
    opts: { churnReason?: string; churnNote?: string } = {},
  ): Promise<Client> {
    assertAuthz(actor, "client:transition");
    // R30-C: offboarding/archive sweep is SA-only (RLS SA-only
    // revocation tables); Admin keeps non-terminal transitions.
    assertOffboardingActor(actor.role, to);
    assertAuthz(actor, "client:read", tenantId);
    const updated = await this.repo.runner.scoped(tenantId, async (tx) => {
      const t = await this.repo.findTenant(tx, tenantId);
      if (!t) throw notFoundOpaque();
      if (t.status === to && isOffboardingTarget(to)) {
        // Idempotent replay: re-sweep, no version bump, audit only
        // if the replay actually revoked something.
        const sweep = await applyClientOffboardingSweep(tx, {
          tenantId, to, actorId: actor.id, now: this.now(),
        });
        if (sweepRevocationTotal(sweep) > 0)
          await this.repo.appendAudit(tx, actor as never, "client.offboarding_sweep", {
            tenantId, targetType: "Tenant", targetId: tenantId,
            detail: { to, replay: true, sweep: { ...sweep } },
          });
        return t;
      }
      if (!(CLIENT_TRANSITIONS[t.status as ClientStatus] ?? []).includes(to))
        throw conflict(`Client cannot move ${t.status} -> ${to}`, "INVALID_TRANSITION");
      const churn = to === "CHURNED" ? requireChurnRecord(opts) : (rejectChurnPayload(opts), null);
      if (to === "ACTIVE") {
        // Same onboarding gate as workflows — one truth, no bypass via
        // the domain surface.
        const f = await this.repo.onboardingFacts(tx, tenantId);
        const missing = [
          ...(f.contacts === 0 ? ["contacts"] : []),
          ...(f.businessUnits === 0 ? ["services/businessUnit"] : []),
          ...(f.taxProfiles === 0 ? ["taxProfile"] : []),
          ...(f.signedContracts === 0 ? ["signedContract"] : []),
          ...(f.accountManagers === 0 ? ["accountManager"] : []),
        ];
        if (missing.length)
          throw conflict(`Onboarding incomplete, missing: ${missing.join(", ")}`, "GATE_ONBOARDING");
      }
      const terminal = to === "ARCHIVED" || to === "CHURNED";
      if (!(await this.repo.updateTenantStatus(
        tx, tenantId, t.version, to as never, terminal ? this.now() : undefined,
        churn ?? undefined)))
        throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION");
      const sweep = isOffboardingTarget(to)
        ? await applyClientOffboardingSweep(tx, {
          tenantId, to, actorId: actor.id, now: this.now(),
        })
        : null;
      await this.repo.appendAudit(tx, actor as never, `client.${to.toLowerCase()}`, {
        tenantId, targetType: "Tenant", targetId: tenantId,
        detail: {
          from: t.status, to, ...(churn ?? {}),
          ...(sweep ? {
            sweep: { ...sweep },
            dataExport: clientDataExportSlot(tenantId, to, {
              invoices: sweep.preservedInvoices,
              reports: sweep.preservedReports,
              auditEntries: sweep.preservedAuditEntries,
            }),
          } : {}),
        },
      });
      return (await this.repo.findTenant(tx, tenantId))!;
    });
    return this.projectClient(actor, updated, new Map());
  }
  /** Idempotent roster migration: evidenced names -> Tenant rows,
   *  SETUP_PENDING, zero money. SA only. Existing brandName rows are
   *  left untouched (never overwritten with seed values). */
  async seedRosterTenants(actor: CanonicalActor): Promise<{
    created: string[]; existing: string[]; source: "DB_CANONICAL";
  }> {
    if (actor.role !== "SUPER_ADMIN" || actor.isActive === false)
      throw forbidden("Roster seeding is Super Admin only");
    return this.repo.runner.agency(async (tx) => {
      const created: string[] = []; const existing: string[] = [];
      for (const entry of ROSTER_SEED) {
        if (await this.repo.findTenantByBrandName(tx, entry.name)) {
          existing.push(entry.name); continue;
        }
        const t = await this.repo.createTenant(tx, {
          legalName: entry.name, brandName: entry.name, currency: "INR",
          status: "SETUP_PENDING",
          relationshipKind: entry.relationshipKind as never,
          evidenceKind: entry.evidenceKind as never,
        });
        await this.repo.appendAudit(tx, actor as never, "client.roster_seed", {
          tenantId: t.id, targetType: "Tenant", targetId: t.id,
          detail: { relationshipKind: entry.relationshipKind, evidenceKind: entry.evidenceKind },
        });
        created.push(entry.name);
      }
      return { created, existing, source: "DB_CANONICAL" as const };
    });
  }

  // ---- tickets ----
  private ticketView(t: Ticket): TicketView {
    const nowMs = this.now().getTime();
    const status = wireTicketStatus(t.status);
    const open = status !== "RESOLVED" && status !== "CLOSED";
    const firstDue = (t.firstResponseDueAt ?? t.slaDueAt).toISOString();
    return {
      id: t.id, clientId: t.tenantId, title: t.title,
      priority: t.priority as TicketPriority, status,
      // Category carries the subject link for tickets raised from an
      // approval/task (`approval:<id>` / `task:<id>`; no FK column in
      // schema yet — see run27-a report schema need).
      category: t.category ?? undefined, assigneeId: t.assigneeId ?? undefined,
      createdAt: t.createdAt.toISOString(),
      firstResponseDueAt: firstDue,
      resolutionDueAt: t.slaDueAt.toISOString(),
      firstRespondedAt: t.firstResponseAt?.toISOString(),
      resolvedAt: t.resolvedAt?.toISOString(),
      sla: {
        responseDueAt: firstDue, resolutionDueAt: t.slaDueAt.toISOString(),
        responseBreached: t.firstResponseAt
          ? t.firstResponseAt.getTime() > new Date(firstDue).getTime()
          : nowMs > new Date(firstDue).getTime(),
        resolutionBreached: t.resolvedAt
          ? t.resolvedAt.getTime() > t.slaDueAt.getTime()
          : open && nowMs > t.slaDueAt.getTime(),
      },
    };
  }
  async listTickets(actor: CanonicalActor): Promise<TicketView[]> {
    const ids = this.scopedTenantIds(actor);
    const rows = ids === null
      ? await this.repo.runner.agency((tx) => this.repo.listAllTickets(tx))
      : (await Promise.all(ids.map((id) =>
          this.repo.runner.scoped(id, (tx) => this.repo.listTicketsForTenant(tx, id))))).flat();
    return rows.map((t) => this.ticketView(t));
  }
  private async loadTicket(actor: CanonicalActor, ticketId: string): Promise<Ticket> {
    const ids = this.scopedTenantIds(actor);
    if (ids === null) {
      const t = await this.repo.runner.agency((tx) => this.repo.findTicketById(tx, ticketId));
      if (!t) throw notFoundOpaque();
      return t;
    }
    for (const tenantId of ids) {
      const t = await this.repo.runner.scoped(tenantId, (tx) =>
        this.repo.findTicket(tx, tenantId, ticketId));
      if (t) return t;
    }
    throw notFoundOpaque();
  }
  async getTicket(actor: CanonicalActor, ticketId: string): Promise<TicketView> {
    return this.ticketView(await this.loadTicket(actor, ticketId));
  }
  async createTicket(
    actor: CanonicalActor,
    dto: { clientId: string; title: string; priority: TicketPriority; category?: string; description?: string; assigneeId?: string; idempotencyKey?: string },
  ): Promise<TicketView> {
    assertAuthz(actor, "ticket:create", dto.clientId);
    // C-16 remainder: ticket free text is aggregate-only.
    const idProblems = identifiableDataProblems({
      title: dto.title ?? "", category: dto.category ?? "", description: dto.description ?? "",
    });
    if (idProblems.length) throw validation(idProblems.join("; "), "IDENTIFIABLE_DATA");
    if (dto.assigneeId && actor.role === "CLIENT")
      throw validation("Clients cannot assign tickets", "DTO");
    const sla = SLA_HOURS[dto.priority];
    if (!sla) throw validation("priority must be P1..P4", "DTO");
    const dedupeKey = dto.idempotencyKey
      ? `domain:ticket:create:${actor.id}:${dto.idempotencyKey}` : null;
    const t0 = this.now();
    const ticket = await this.repo.runner.scoped(dto.clientId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, dto.clientId);
      if (!tenant) throw notFoundOpaque();
      assertClientNotFrozen(tenant.status, "ticket");
      if (dedupeKey) {
        const prior = await this.repo.findOutboxByDedupe(tx, dedupeKey);
        const priorId = (prior?.payload as { ticketId?: string } | null)?.ticketId;
        if (priorId) {
          const existing = await this.repo.findTicket(tx, dto.clientId, priorId);
          if (existing) {
            if (existing.title !== dto.title)
              throw conflict("Idempotency key reused with different payload", "IDEMPOTENCY_MISMATCH");
            return existing;
          }
        }
      }
      const created = await this.repo.createTicket(tx, {
        tenantId: dto.clientId, title: dto.title, priority: dto.priority,
        status: "OPEN", createdById: actor.id, category: dto.category ?? null,
        assigneeId: dto.assigneeId ?? null,
        firstResponseDueAt: new Date(t0.getTime() + sla.response * 3600_000),
        slaDueAt: new Date(t0.getTime() + sla.resolution * 3600_000),
      });
      if (dto.description)
        await this.repo.createTicketMessage(tx, {
          tenantId: dto.clientId, ticketId: created.id, authorId: actor.id,
          body: dto.description, visibility: "CLIENT",
        });
      await this.repo.appendAudit(tx, actor as never, "ticket.create", {
        tenantId: dto.clientId, targetType: "Ticket", targetId: created.id,
        detail: { priority: dto.priority, category: dto.category ?? null },
      });
      if (dedupeKey)
        await this.repo.enqueueOutboxDeduped(tx, {
          tenantId: dto.clientId, aggregateType: "Ticket", aggregateId: created.id,
          eventType: "DOMAIN_TICKET_CREATED", dedupeKey,
          payload: { ticketId: created.id } as never,
          status: "PENDING", availableAt: t0,
        });
      return created;
    });
    return this.ticketView(ticket);
  }
  /** R27-A vertical slice: raise a ticket FROM an approval. The client
   *  is derived from the approval row (never caller-supplied), the
   *  exact submitted version + sha ride in the first message, and the
   *  category links back (`approval:<id>`; Ticket has no subject FK
   *  column yet — schema need in run27-a report, not faked). */
  async createTicketFromApproval(
    actor: CanonicalActor, approvalId: string,
    dto: { title?: string; priority?: TicketPriority; description?: string; idempotencyKey?: string },
  ): Promise<TicketView> {
    const approval = await this.loadApproval(actor, approvalId);
    assertAuthz(actor, "approval:read", approval.tenantId);
    const latest = await this.latestVersionOf(approval.tenantId, approvalId);
    const versionNote = latest
      ? `Approval ${approvalId} exact version v${latest.version} (sha256 ${latest.sha256 ?? "not recorded"}), status ${approval.status}.`
      : `Approval ${approvalId}, status ${approval.status} (no submitted version row).`;
    return this.createTicket(actor, {
      clientId: approval.tenantId,
      title: dto.title?.trim() || `Follow-up: ${approval.title ?? "approval"}`,
      priority: dto.priority ?? "P3",
      category: `approval:${approvalId}`,
      description: [versionNote, dto.description?.trim()].filter(Boolean).join("\n"),
      idempotencyKey: dto.idempotencyKey,
    });
  }
  /** Same slice step from a task. Clients never see internal tasks, so
   *  a client actor gets the opaque not-found, not a ticket. */
  async createTicketFromTask(
    actor: CanonicalActor, taskId: string,
    dto: { title?: string; priority?: TicketPriority; description?: string; idempotencyKey?: string },
  ): Promise<TicketView> {
    const task = await this.loadById(actor, taskId,
      (tx) => this.repo.findTaskById(tx, taskId),
      (tx, tenantId) => this.repo.findTask(tx, tenantId, taskId));
    assertAuthz(actor, "task:read", task.tenantId); // CLIENT denied here
    return this.createTicket(actor, {
      clientId: task.tenantId,
      title: dto.title?.trim() || `Follow-up: ${task.title}`,
      priority: dto.priority ?? "P3",
      category: `task:${taskId}`,
      description: [
        `Task ${taskId} "${task.title}", status ${task.status}.`,
        dto.description?.trim(),
      ].filter(Boolean).join("\n"),
      idempotencyKey: dto.idempotencyKey,
    });
  }
  async transitionTicket(
    actor: CanonicalActor, ticketId: string, to: TicketStatus,
  ): Promise<TicketView> {
    const existing = await this.loadTicket(actor, ticketId);
    assertAuthz(actor, "ticket:transition", existing.tenantId);
    if (actor.role === "CLIENT" && to !== "CLOSED")
      throw forbidden("Clients cannot move ticket workflow");
    const from = wireTicketStatus(existing.status);
    if (!(TICKET_FLOW[from] ?? []).includes(to))
      throw conflict(`Invalid ticket transition ${from} -> ${to}`, "INVALID_TRANSITION");
    const updated = await this.repo.runner.scoped(existing.tenantId, async (tx) => {
      const ok = await this.repo.updateTicket(tx, existing.tenantId, ticketId, existing.version, {
        status: dbTicketStatus(to) as never,
        resolvedAt: to === "RESOLVED" ? this.now() : to === "IN_PROGRESS" ? null : existing.resolvedAt,
      });
      if (!ok) throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION");
      await this.repo.appendAudit(tx, actor as never, "ticket.transition", {
        tenantId: existing.tenantId, targetType: "Ticket", targetId: ticketId,
        detail: { from, to },
      });
      return (await this.repo.findTicket(tx, existing.tenantId, ticketId))!;
    });
    return this.ticketView(updated);
  }
  async listTicketMessages(actor: CanonicalActor, ticketId: string): Promise<TicketMessage[]> {
    const ticket = await this.loadTicket(actor, ticketId);
    const rows = await this.repo.runner.scoped(ticket.tenantId, (tx) =>
      this.repo.listTicketMessages(tx, ticket.tenantId, ticketId));
    return rows
      .filter((m) => !(actor.role === "CLIENT" && m.visibility === "INTERNAL"))
      .map((m) => ({
        id: m.id, ticketId: m.ticketId, authorId: m.authorId, body: m.body,
        internal: m.visibility === "INTERNAL",
        createdAt: m.createdAt.toISOString(),
      }));
  }
  async addTicketMessage(
    actor: CanonicalActor, ticketId: string,
    dto: { body: string; internal?: boolean; idempotencyKey?: string },
  ): Promise<TicketMessage> {
    const ticket = await this.loadTicket(actor, ticketId);
    assertAuthz(actor, dto.internal ? "ticket:message:internal" : "ticket:message", ticket.tenantId);
    const idProblems = identifiableDataProblems({ body: dto.body ?? "" });
    if (idProblems.length) throw validation(idProblems.join("; "), "IDENTIFIABLE_DATA");
    if (wireTicketStatus(ticket.status) === "CLOSED")
      throw conflict("Ticket is CLOSED", "INVALID_TRANSITION");
    const dedupeKey = dto.idempotencyKey
      ? `domain:ticket:message:${actor.id}:${dto.idempotencyKey}` : null;
    const message = await this.repo.runner.scoped(ticket.tenantId, async (tx: WorkflowTx) => {
      if (dedupeKey) {
        const prior = await this.repo.findOutboxByDedupe(tx, dedupeKey);
        const priorId = (prior?.payload as { messageId?: string } | null)?.messageId;
        if (priorId) {
          const rows = await this.repo.listTicketMessages(tx, ticket.tenantId, ticketId);
          const existing = rows.find((m) => m.id === priorId);
          if (existing) return existing;
        }
      }
      const created = await this.repo.createTicketMessage(tx, {
        tenantId: ticket.tenantId, ticketId, authorId: actor.id, body: dto.body,
        visibility: dto.internal ? "INTERNAL" : "CLIENT",
      });
      if (actor.role !== "CLIENT" && !ticket.firstResponseAt)
        await this.repo.updateTicket(tx, ticket.tenantId, ticketId, ticket.version, {
          firstResponseAt: this.now(),
        });
      await this.repo.appendAudit(tx, actor as never, "ticket.message", {
        tenantId: ticket.tenantId, targetType: "Ticket", targetId: ticketId,
        detail: { internal: dto.internal ?? false },
      });
      if (dedupeKey)
        await this.repo.enqueueOutboxDeduped(tx, {
          tenantId: ticket.tenantId, aggregateType: "Ticket", aggregateId: ticketId,
          eventType: "DOMAIN_TICKET_MESSAGE", dedupeKey,
          payload: { messageId: created.id } as never,
          status: "PENDING", availableAt: this.now(),
        });
      return created;
    });
    return {
      id: message.id, ticketId: message.ticketId, authorId: message.authorId,
      body: message.body, internal: message.visibility === "INTERNAL",
      createdAt: message.createdAt.toISOString(),
    };
  }

  // ---- R26 one-truth completion: remaining entities on DB rows ----
  // users/grants(read)/assignments/workload/leads/projects/tasks/
  // approvals/reports/files(read)/agreements/settings/audit. Where the
  // existing schema or the legacy DTO cannot represent the operation
  // without inventing data, the method fails closed NOT_CONNECTED
  // (503, named reason) — see run26/a-one-truth docs for the exact
  // schema needs handed to Team B. Leads/approvals/reports delegate
  // to the DB workflow services so business law exists exactly once.

  private lifecycleSvc?: DbLifecycleFinanceService;
  private contentSvc?: DbContentWorkflowService;
  private lifecycle(): DbLifecycleFinanceService {
    return (this.lifecycleSvc ??= new DbLifecycleFinanceService(this.repo, this.now));
  }
  private content(): DbContentWorkflowService {
    return (this.contentSvc ??= new DbContentWorkflowService(this.repo, this.now));
  }
  private wfActor(actor: CanonicalActor): WorkflowActor {
    return {
      id: actor.id, role: actor.role as WorkflowActor["role"],
      tenantId: actor.tenantId, accessibleTenantIds: actor.accessibleTenantIds,
      assignedTenantIds: actor.assignedTenantIds,
      contactType: actor.contactType ?? null, isActive: actor.isActive,
      powerGrants: actor.powerGrants,
    };
  }
  private notConnected(what: string, reason: string): never {
    throw unavailable(`${what} is setup-pending: ${reason}`, "NOT_CONNECTED");
  }
  private async dedupe<T>(
    tx: WorkflowTx, actor: CanonicalActor, action: string,
    key: string | undefined, tenantId: string | null,
    findPrior: (priorId: string) => Promise<T | null>,
    create: () => Promise<{ id: string; value: T }>,
  ): Promise<T> {
    // Transactional-outbox idempotency (same tx as the business row):
    // key scoped to actor+action; replay returns the original row.
    if (!key) return (await create()).value;
    const dedupeKey = `domain:${action}:${actor.id}:${key}`;
    const prior = await this.repo.findOutboxByDedupe(tx, dedupeKey);
    const priorId = (prior?.payload as { entityId?: string } | null)?.entityId;
    if (priorId) {
      const existing = await findPrior(priorId);
      if (existing) return existing;
    }
    const { id, value } = await create();
    await this.repo.enqueueOutboxDeduped(tx, {
      tenantId, aggregateType: action, aggregateId: id,
      eventType: `DOMAIN_${action.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}`,
      dedupeKey, payload: { entityId: id } as never,
      status: "PENDING", availableAt: this.now(),
    });
    return value;
  }

  // ---- users / grants / assignments / workload ----
  private projectUser(u: DbUser, capacity: number | null): User {
    const roleMap: Record<string, Role> = {
      SUPER_ADMIN: "SA", ADMIN: "ADMIN", ACCOUNT_MANAGER: "AM",
      TEAM: "TEAM", CLIENT: "CLIENT",
    };
    return {
      id: u.id, name: u.displayName, role: roleMap[u.role] ?? "TEAM",
      specialist: u.specialistType ?? undefined,
      specialistTypes: u.specialistType ? [u.specialistType] : undefined,
      contactType: u.contactType ?? undefined,
      clientId: u.tenantId ?? undefined,
      capacityHoursPerWeek: capacity, active: u.isActive,
    };
  }
  async listUsers(actor: CanonicalActor): Promise<User[]> {
    assertAuthz(actor, "user:list");
    const run = async (tx: WorkflowTx): Promise<User[]> => {
      const all = await this.repo.listUsers(tx);
      let visible = all;
      if (actor.role === "ACCOUNT_MANAGER") {
        const mine = actor.assignedTenantIds ?? []; // R38 F-E1
        const assignments = await this.repo.listAssignmentsForTenants(tx, mine);
        const ids = new Set([actor.id, ...assignments.map((a) => a.userId)]);
        visible = all.filter((u) => ids.has(u.id) || (u.tenantId !== null && mine.includes(u.tenantId)));
      } else if (actor.role === "TEAM") {
        visible = all.filter((u) => u.id === actor.id);
      }
      const caps = await this.repo.listCapacityProfiles(tx, visible.map((u) => u.id));
      const capBy = new Map(caps.map((c) => [c.userId, c.capacityHoursPerWeek]));
      return visible.map((u) => this.projectUser(u, capBy.get(u.id) ?? null));
    };
    return isAgencyWide(actor)
      ? this.repo.runner.agency(run)
      : this.repo.runner.scoped(actor.tenantId, run);
  }
  async createUser(actor: CanonicalActor): Promise<never> {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Only SA creates users");
    return this.notConnected("Member creation",
      "a DB User needs email + Keycloak identity/invite (identity flow, not this surface); no pending/seed user is fabricated");
  }
  async listGrants(actor: CanonicalActor, userId?: string): Promise<Grant[]> {
    const target = userId ?? actor.id;
    if (actor.role !== "SUPER_ADMIN" && target !== actor.id)
      throw forbidden("Can only list own grants");
    const rows = await this.repo.runner.scoped(actor.tenantId, (tx) =>
      this.repo.listPowerGrantsForUser(tx, target));
    const permMap: Record<string, string> = {
      "APPROVALS:APPROVE": "approval:decide", "REPORTS:PUBLISH": "report:publish",
      "PROJECTS:EDIT": "task:assign", "CRM:EDIT": "lead:manage",
      "FINANCE:FINANCE_VIEW": "money:read",
    };
    return rows.map((g) => ({
      id: g.id, userId: g.userId,
      permission: permMap[`${g.module}:${g.action}`] ?? `${g.module.toLowerCase()}:${g.action.toLowerCase()}`,
      clientId: g.tenantId ?? undefined,
      expiresAt: g.expiresAt?.toISOString() ?? null,
      revokedAt: g.revokedAt?.toISOString(), grantedBy: g.grantedById,
    }));
  }
  async grantPermission(actor: CanonicalActor): Promise<never> {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Only SA grants permissions");
    return this.notConnected("Domain grant writes (retired duplicate)",
      "canonical power grants live at POST /admin/members/:id/power-grants (module/action vocabulary); this legacy permission-string path no longer writes a second truth");
  }
  async revokeGrant(actor: CanonicalActor): Promise<never> {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Only SA revokes grants");
    return this.notConnected("Domain grant writes (retired duplicate)",
      "canonical revoke lives at POST /admin/members/:id/power-grants/:grantId/revoke");
  }
  async assignUserToClient(
    actor: CanonicalActor,
    dto: { userId: string; clientId: string; kind: "AM" | "TEAM"; reason?: string; idempotencyKey?: string },
  ): Promise<Assignment> {
    if (!isAgencyWide(actor)) throw forbidden("Only SA/Admin assign people to clients");
    const kind = dto.kind === "AM" ? "ACCOUNT_MANAGER" : "TEAM";
    return this.repo.runner.scoped(dto.clientId, async (tx) => {
      if (!(await this.repo.findTenant(tx, dto.clientId))) throw notFoundOpaque();
      const target = await this.repo.findUserById(tx, dto.userId);
      if (!target || !target.isActive) throw validation("userId does not exist or is inactive");
      if (target.role !== kind)
        throw validation(`Assignment kind ${dto.kind} does not match user role ${target.role}`);
      const existing = await this.repo.findLiveAssignmentRow(tx, dto.clientId, dto.userId, kind);
      if (existing)
        return { id: existing.id, userId: existing.userId, clientId: existing.tenantId, kind: dto.kind, active: true };
      await this.repo.createAssignment(tx, {
        userId: dto.userId, tenantId: dto.clientId, assignedById: actor.id,
        reason: dto.reason?.trim() || "Assigned via domain surface", kind, unassignedAt: null,
      });
      const created = await this.repo.findLiveAssignmentRow(tx, dto.clientId, dto.userId, kind);
      await this.repo.createAssignmentEvent(tx, {
        action: "ASSIGN", tenantId: dto.clientId, toUserId: dto.userId, actedById: actor.id,
      });
      await this.repo.appendAudit(tx, actor as never, "assignment.create", {
        tenantId: dto.clientId, targetType: "ClientAssignment",
        targetId: created?.id ?? dto.userId,
        detail: { userId: dto.userId, kind },
      });
      return {
        id: created?.id ?? "", userId: dto.userId, clientId: dto.clientId,
        kind: dto.kind, active: true,
      };
    });
  }
  async getWorkload(actor: CanonicalActor, userId: string): Promise<Workload> {
    if (actor.role === "CLIENT") throw forbidden("Clients cannot view workload");
    if ((actor.role === "TEAM" || actor.role === "ACCOUNT_MANAGER") && userId !== actor.id)
      throw forbidden("Team/AM see own workload only");
    const run = async (tx: WorkflowTx): Promise<Workload> => {
      const user = await this.repo.findUserById(tx, userId);
      if (!user) throw notFoundOpaque();
      const taskIds = new Set(await this.repo.listTaskIdsForUser(tx, userId));
      const tasks = (await this.repo.listAllTasks(tx))
        .filter((t) => taskIds.has(t.id) && OPEN_TASK_STATUSES.includes(t.status));
      const allocated = tasks.reduce((s, t) => s + (t.estimateHours ?? 0), 0);
      const cap = await this.repo.findCapacityProfile(tx, userId);
      return {
        userId, capacityHoursPerWeek: cap?.capacityHoursPerWeek ?? null,
        allocatedOpenHours: allocated,
        remainingHours: cap ? cap.capacityHoursPerWeek - allocated : null,
        openTaskCount: tasks.length,
      };
    };
    return isAgencyWide(actor) ? this.repo.runner.agency(run)
      : this.repo.runner.scoped(actor.tenantId, run);
  }

  // ---- leads (delegate to canonical DB lifecycle service) ----
  private projectLead(actor: CanonicalActor, l: DbLead): Lead {
    const stageMap: Record<string, LeadStatus> = {
      LEAD: "NEW", DISCOVERY: "CONTACTED", PROPOSAL: "PROPOSAL",
      SIGNED_CONTRACT: "WON", ONBOARDING: "WON", KICKOFF: "WON",
      MONTHLY_WORK: "WON", REPORT: "WON", RENEW: "WON", LOST: "LOST",
    };
    const out: Lead = {
      id: l.id, name: l.contactName, status: stageMap[l.stage] ?? "NEW",
      ownerId: l.ownerId ?? undefined,
    };
    if (actor.role === "SUPER_ADMIN" && l.estimatedValuePaise !== null)
      out.estimatedValue = l.estimatedValuePaise / 100;
    return out;
  }
  async listLeads(actor: CanonicalActor): Promise<Lead[]> {
    assertAuthz(actor, "lead:staff");
    const rows = await this.lifecycle().listLeads(this.wfActor(actor));
    return rows.map((l) => this.projectLead(actor, l));
  }
  async createLead(
    actor: CanonicalActor,
    dto: { name: string; company?: string; ownerId?: string; estimatedValue?: number;
      source?: string; niche?: string; idempotencyKey?: string },
  ): Promise<Lead> {
    assertAuthz(actor, "lead:staff");
    if (dto.estimatedValue !== undefined && actor.role !== "SUPER_ADMIN")
      throw forbidden("Money fields are SA-only", "MONEY_FORBIDDEN");
    if (!dto.source?.trim() || !dto.niche?.trim())
      throw validation(
        "Canonical lead creation requires source and niche (DB Lead columns); company alone cannot be stored — pass source+niche or use POST /workflows/leads",
        "LEAD_FIELDS");
    const lead = await this.lifecycle().createLead(this.wfActor(actor), {
      contactName: dto.name, source: dto.source, niche: dto.niche, ownerId: dto.ownerId,
    });
    return this.projectLead(actor, lead);
  }
  async transitionLead(
    actor: CanonicalActor, id: string, to: LeadStatus,
  ): Promise<Lead> {
    assertAuthz(actor, "lead:staff");
    const stageMap: Record<string, string> = {
      NEW: "LEAD", CONTACTED: "DISCOVERY", QUALIFIED: "DISCOVERY",
      PROPOSAL: "PROPOSAL", WON: "SIGNED_CONTRACT", LOST: "LOST",
    };
    // Canonical flow has no QUALIFIED stage and WON requires an
    // accepted proposal; the lifecycle service enforces both honestly.
    const lead = await this.lifecycle().moveLead(
      this.wfActor(actor), id, stageMap[to] as never, {});
    return this.projectLead(actor, lead);
  }

  // ---- projects / tasks ----
  private projectProject(p: DbProject): Project {
    const statusMap: Record<string, ProjectStatus> = {
      ACTIVE: "ACTIVE", PAUSED: "ON_HOLD", COMPLETED: "DONE", CANCELLED: "CANCELLED",
    };
    return { id: p.id, clientId: p.tenantId, title: p.name, status: statusMap[p.status] ?? "ACTIVE" };
  }
  async listProjects(actor: CanonicalActor): Promise<Project[]> {
    const ids = this.scopedTenantIds(actor);
    const rows = ids === null
      ? await this.repo.runner.agency((tx) => this.repo.listAllProjects(tx))
      : (await Promise.all(ids.map((id) =>
          this.repo.runner.scoped(id, (tx) => this.repo.listProjectsForTenant(tx, id))))).flat();
    return rows.map((p) => this.projectProject(p));
  }
  async createProject(
    actor: CanonicalActor,
    dto: { clientId: string; title: string; idempotencyKey?: string },
  ): Promise<Project> {
    assertAuthz(actor, "project:write", dto.clientId);
    const created = await this.repo.runner.scoped(dto.clientId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, dto.clientId);
      if (!tenant) throw notFoundOpaque();
      assertClientNotFrozen(tenant.status, "project");
      return this.dedupe(tx, actor, "project:create", dto.idempotencyKey, dto.clientId,
        async (priorId) => {
          const p = await this.repo.findProject(tx, dto.clientId, priorId);
          return p ? this.projectProject(p) : null;
        },
        async () => {
          // DB ProjectStatus has no PLANNED; a created project is
          // ACTIVE (schema need listed for Team B, not faked).
          const p = await this.repo.createProject(tx, {
            tenantId: dto.clientId, name: dto.title, status: "ACTIVE", ownerId: actor.id,
          });
          await this.repo.appendAudit(tx, actor as never, "project.create", {
            tenantId: dto.clientId, targetType: "Project", targetId: p.id,
          });
          return { id: p.id, value: this.projectProject(p) };
        });
    });
    return created;
  }
  async transitionProject(
    actor: CanonicalActor, id: string, to: ProjectStatus,
  ): Promise<Project> {
    const existing = await this.loadById(actor, id,
      (tx) => this.repo.findProjectById(tx, id),
      (tx, tenantId) => this.repo.findProject(tx, tenantId, id));
    assertAuthz(actor, "project:write", existing.tenantId);
    const dbStatus: Record<string, string> = {
      ACTIVE: "ACTIVE", ON_HOLD: "PAUSED", DONE: "COMPLETED", CANCELLED: "CANCELLED",
    };
    if (to === "PLANNED")
      throw validation("DB ProjectStatus has no PLANNED state (schema need); project cannot move back to PLANNED", "SCHEMA_GAP");
    const flow: Record<string, string[]> = {
      ACTIVE: ["ON_HOLD", "DONE", "CANCELLED"], ON_HOLD: ["ACTIVE", "CANCELLED"],
      DONE: [], CANCELLED: [],
    };
    const from = this.projectProject(existing).status;
    if (!(flow[from] ?? []).includes(to))
      throw conflict(`Invalid project transition ${from} -> ${to}`, "INVALID_TRANSITION");
    return this.repo.runner.scoped(existing.tenantId, async (tx) => {
      const ok = await this.repo.updateProject(tx, existing.tenantId, id, existing.version,
        { status: dbStatus[to] as never });
      if (!ok) throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION");
      await this.repo.appendAudit(tx, actor as never, "project.transition", {
        tenantId: existing.tenantId, targetType: "Project", targetId: id,
        detail: { from, to },
      });
      return this.projectProject((await this.repo.findProject(tx, existing.tenantId, id))!);
    });
  }
  /** Resolve a tenant-owned row by id inside actor scope (opaque). */
  private async loadById<T extends { tenantId: string }>(
    actor: CanonicalActor, id: string,
    byId: (tx: WorkflowTx) => Promise<T | null>,
    byTenant: (tx: WorkflowTx, tenantId: string) => Promise<T | null>,
  ): Promise<T> {
    const ids = this.scopedTenantIds(actor);
    if (ids === null) {
      const row = await this.repo.runner.agency(byId);
      if (!row) throw notFoundOpaque();
      return row;
    }
    for (const tenantId of ids) {
      const row = await this.repo.runner.scoped(tenantId, (tx) => byTenant(tx, tenantId));
      if (row) return row;
    }
    throw notFoundOpaque();
  }
  private async projectTasks(rows: DbTask[], tx: WorkflowTx): Promise<Task[]> {
    const assignees = await this.repo.listTaskAssignees(tx, rows.map((t) => t.id));
    const byTask = new Map<string, string>();
    for (const a of assignees) if (!byTask.has(a.taskId)) byTask.set(a.taskId, a.userId);
    return rows.map((t) => ({
      id: t.id, projectId: t.projectId, clientId: t.tenantId, title: t.title,
      assigneeId: byTask.get(t.id), status: t.status as TaskStatus,
      estimateHours: t.estimateHours ?? 0,
      dueAt: t.dueDate?.toISOString(), brief: t.briefInternal,
      priority: t.priority as Task["priority"], module: t.module ?? undefined,
      blockedReason: t.blockedReason ?? undefined,
    }));
  }
  async listTasks(actor: CanonicalActor): Promise<Task[]> {
    if (actor.role === "CLIENT") return [];
    const run = async (tx: WorkflowTx): Promise<Task[]> => {
      let rows: DbTask[];
      if (isAgencyWide(actor)) rows = await this.repo.listAllTasks(tx);
      else if (actor.role === "TEAM") {
        const mine = new Set(await this.repo.listTaskIdsForUser(tx, actor.id));
        rows = (await Promise.all((actor.accessibleTenantIds ?? []).map((id) =>
          this.repo.listTasksForTenant(tx, id)))).flat().filter((t) => mine.has(t.id));
      } else {
        rows = (await Promise.all((actor.accessibleTenantIds ?? []).map((id) =>
          this.repo.listTasksForTenant(tx, id)))).flat();
      }
      return this.projectTasks(rows, tx);
    };
    return isAgencyWide(actor) ? this.repo.runner.agency(run)
      : this.repo.runner.scoped(actor.tenantId, run);
  }
  async getTask(actor: CanonicalActor, id: string): Promise<Task> {
    const row = await this.loadById(actor, id,
      (tx) => this.repo.findTaskById(tx, id),
      (tx, tenantId) => this.repo.findTask(tx, tenantId, id));
    assertAuthz(actor, "task:read", row.tenantId);
    if (actor.role === "TEAM") {
      const mine = await this.repo.runner.scoped(row.tenantId, (tx) =>
        this.repo.listTaskIdsForUser(tx, actor.id));
      if (!mine.includes(id)) throw notFoundOpaque();
    }
    return this.repo.runner.scoped(row.tenantId, async (tx) =>
      (await this.projectTasks([row], tx))[0]);
  }
  private async checkAssignee(
    tx: WorkflowTx, tenantId: string, assigneeId: string, module: string | undefined,
    estimateHours: number, overrideReason?: string, excludeTaskId?: string,
  ): Promise<void> {
    const assignee = await this.repo.findUserById(tx, assigneeId);
    if (!assignee || !assignee.isActive)
      throw validation("Assignee does not exist or is inactive");
    if (assignee.role !== "TEAM" && assignee.role !== "ACCOUNT_MANAGER")
      throw validation("Assignee must be Team or AM");
    // R39-C data-mix: assignee must hold a LIVE assignment to THIS
    // client — otherwise a task of client A is linked to a member
    // scoped only to client B (workload/notification/dashboard leak
    // surface, and the member cannot even open the task).
    if (!(await this.repo.findLiveAssignment(tx, tenantId, assigneeId, assignee.role)))
      throw validation("Assignee is not assigned to this client", "ASSIGNEE_NOT_ON_CLIENT");
    const cap = await this.repo.findCapacityProfile(tx, assigneeId);
    if (cap) {
      const mine = new Set(await this.repo.listTaskIdsForUser(tx, assigneeId));
      const allocated = (await this.repo.listAllTasks(tx))
        .filter((t) => mine.has(t.id) && t.id !== excludeTaskId &&
          OPEN_TASK_STATUSES.includes(t.status))
        .reduce((s, t) => s + (t.estimateHours ?? 0), 0);
      if (allocated + estimateHours > cap.capacityHoursPerWeek)
        throw conflict(
          `Capacity exceeded: ${allocated}+${estimateHours}h > ${cap.capacityHoursPerWeek}h/week`,
          "CAPACITY_EXCEEDED");
    }
    // No CapacityProfile = capacity unverifiable (setup-pending);
    // assignment proceeds without an invented 40h assumption.
    if (module) {
      const check = checkCraftAssignment({
        module: module as WorkModule,
        assigneeCrafts: assignee.specialistType ? [assignee.specialistType as never] : [],
        overrideReason,
      });
      if (!check.ok) throw validation(check.reason, "CROSS_CRAFT");
    }
  }
  async createTask(
    actor: CanonicalActor,
    dto: { projectId: string; title: string; brief?: string; priority?: string;
      module?: string; assigneeId?: string; estimateHours?: number; dueAt?: string;
      dependsOnTaskIds?: string[]; craftOverrideReason?: string; idempotencyKey?: string },
  ): Promise<Task> {
    if (actor.role === "CLIENT") throw forbidden("Clients cannot create tasks");
    if (dto.dependsOnTaskIds?.length)
      return this.notConnected("Task dependencies",
        "no TaskDependency table/column in the existing schema; dependencies are refused, never silently dropped (Team B schema need)");
    const project = await this.loadById(actor, dto.projectId,
      (tx) => this.repo.findProjectById(tx, dto.projectId),
      (tx, tenantId) => this.repo.findProject(tx, tenantId, dto.projectId));
    assertAuthz(actor, "task:write", project.tenantId);
    const briefProblems = validateTaskBrief(dto as never);
    if (briefProblems.length) throw validation(briefProblems.join("; "), "TASK_BRIEF");
    if (dto.module && !POWER_MODULES.includes(dto.module))
      throw validation(`module must be one of ${POWER_MODULES.join(", ")}`, "MODULE");
    const estimate = dto.estimateHours ?? 1;
    if (!(estimate > 0)) throw validation("estimateHours must be > 0");
    const assigneeId = dto.assigneeId ?? (actor.role === "TEAM" ? actor.id : undefined);
    if (actor.role === "TEAM" && assigneeId !== actor.id)
      throw forbidden("Team can only create own tasks");
    return this.repo.runner.scoped(project.tenantId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, project.tenantId);
      if (!tenant) throw notFoundOpaque();
      assertClientNotFrozen(tenant.status, "task");
      if (assigneeId)
        await this.checkAssignee(tx, project.tenantId, assigneeId, dto.module, estimate, dto.craftOverrideReason);
      return this.dedupe(tx, actor, "task:create", dto.idempotencyKey, project.tenantId,
        async (priorId) => {
          const t = await this.repo.findTask(tx, project.tenantId, priorId);
          return t ? (await this.projectTasks([t], tx))[0] : null;
        },
        async () => {
          const t = await this.repo.createTask(tx, {
            tenantId: project.tenantId, projectId: project.id, title: dto.title,
            briefInternal: (dto.brief ?? "").trim(), status: "TODO",
            module: (dto.module ?? null) as never,
            priority: (dto.priority ?? "MEDIUM") as never,
            dueDate: dto.dueAt ? new Date(dto.dueAt) : null,
            createdById: actor.id, accountableOwnerId: assigneeId ?? null,
            estimateHours: estimate,
          });
          if (assigneeId) await this.repo.setTaskAssignee(tx, t.id, assigneeId);
          await this.repo.appendAudit(tx, actor as never, "task.create", {
            tenantId: project.tenantId, targetType: "Task", targetId: t.id,
            detail: { assigneeId: assigneeId ?? null },
          });
          return { id: t.id, value: (await this.projectTasks([t], tx))[0] };
        });
    });
  }
  async assignTask(
    actor: CanonicalActor, taskId: string, assigneeId: string,
    craftOverrideReason?: string,
  ): Promise<Task> {
    const row = await this.loadById(actor, taskId,
      (tx) => this.repo.findTaskById(tx, taskId),
      (tx, tenantId) => this.repo.findTask(tx, tenantId, taskId));
    assertAuthz(actor, "task:assign", row.tenantId);
    if (row.status === "DONE" || row.status === "CANCELLED")
      throw conflict("Cannot assign a finished task", "INVALID_TRANSITION");
    return this.repo.runner.scoped(row.tenantId, async (tx) => {
      await this.checkAssignee(tx, row.tenantId, assigneeId, row.module ?? undefined,
        row.estimateHours ?? 0, craftOverrideReason, taskId);
      await this.repo.setTaskAssignee(tx, taskId, assigneeId);
      await this.repo.updateTask(tx, row.tenantId, taskId, row.version,
        { accountableOwnerId: assigneeId });
      await this.repo.appendAudit(tx, actor as never, "task.assign", {
        tenantId: row.tenantId, targetType: "Task", targetId: taskId,
        detail: { assigneeId },
      });
      const updated = (await this.repo.findTask(tx, row.tenantId, taskId))!;
      return (await this.projectTasks([updated], tx))[0];
    });
  }
  async transitionTask(
    actor: CanonicalActor, id: string, to: TaskStatus, blockedReason?: string,
  ): Promise<Task> {
    const row = await this.loadById(actor, id,
      (tx) => this.repo.findTaskById(tx, id),
      (tx, tenantId) => this.repo.findTask(tx, tenantId, id));
    assertAuthz(actor, "task:write", row.tenantId);
    if (actor.role === "TEAM") {
      const mine = await this.repo.runner.scoped(row.tenantId, (tx) =>
        this.repo.listTaskIdsForUser(tx, actor.id));
      if (!mine.includes(id)) throw notFoundOpaque();
    }
    const blockedProblems = validateBlockedTransition(to, blockedReason);
    if (blockedProblems.length) throw validation(blockedProblems.join("; "), "BLOCKED_REASON");
    const flow: Record<string, string[]> = {
      TODO: ["IN_PROGRESS", "BLOCKED", "CANCELLED"],
      IN_PROGRESS: ["IN_REVIEW", "BLOCKED", "DONE", "CANCELLED"],
      IN_REVIEW: ["IN_PROGRESS", "DONE", "BLOCKED"],
      BLOCKED: ["TODO", "IN_PROGRESS", "CANCELLED"], DONE: [], CANCELLED: [],
    };
    if (!(flow[row.status] ?? []).includes(to))
      throw conflict(`Invalid task transition ${row.status} -> ${to}`, "INVALID_TRANSITION");
    return this.repo.runner.scoped(row.tenantId, async (tx) => {
      const ok = await this.repo.updateTask(tx, row.tenantId, id, row.version, {
        status: to as never,
        blockedReason: to === "BLOCKED" ? blockedReason!.trim() : null,
        completedAt: to === "DONE" ? this.now() : null,
      });
      if (!ok) throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION");
      await this.repo.appendAudit(tx, actor as never, "task.transition", {
        tenantId: row.tenantId, targetType: "Task", targetId: id,
        detail: { from: row.status, to },
      });
      const updated = (await this.repo.findTask(tx, row.tenantId, id))!;
      return (await this.projectTasks([updated], tx))[0];
    });
  }

  // ---- approvals / reports (delegate to DB content service) ----
  /** Wire `version` = latest ApprovalVersion sequence (the exact
   *  version a decider locks expectedVersion against) and
   *  artefactSha256 = that version's hash. R27-A fix: this previously
   *  projected Approval.fileVersion, so a client could be shown (and
   *  try to decide) a version number that was never submitted. When
   *  no version row exists, version falls back to fileVersion and no
   *  sha is claimed. */
  private projectApproval(
    a: DbApproval, latest?: { version: number; sha256: string | null } | null,
  ): Approval {
    return {
      id: a.id, clientId: a.tenantId, subjectType: a.subjectType ?? "file",
      subjectId: a.subjectId ?? a.fileId, title: a.title ?? "",
      makerId: a.requestedById ?? "", status: a.status as ApprovalStatus,
      version: latest?.version ?? a.fileVersion, revision: a.version,
      artefactSha256: latest?.sha256 ?? undefined,
      assignedApproverId: a.assignedApproverId ?? undefined,
      decidedBy: a.decidedById ?? undefined,
      decidedAt: a.decidedAt?.toISOString(), decisionNote: a.comment ?? undefined,
    };
  }
  private async latestVersionOf(
    tenantId: string, approvalId: string,
  ): Promise<{ version: number; sha256: string | null } | null> {
    const versions = await this.repo.runner.scoped(tenantId, (tx) =>
      this.repo.listApprovalVersions(tx, [approvalId]));
    return versions.reduce<{ version: number; sha256: string | null } | null>(
      (best, v) => (!best || v.version > best.version
        ? { version: v.version, sha256: v.sha256 } : best), null);
  }
  private async projectApprovalFresh(a: DbApproval): Promise<Approval> {
    return this.projectApproval(a, await this.latestVersionOf(a.tenantId, a.id));
  }
  async listApprovals(actor: CanonicalActor): Promise<Approval[]> {
    // R40-A E2: approval enumeration assigned-only (approval:read).
    const scoped = this.scopedTenantIds(actor);
    const ids = scoped === null ? null
      : scoped.filter((id) => decideAuthz(actor, "approval:read", id).allow);
    const load = async (tx: WorkflowTx, rows: DbApproval[]): Promise<Approval[]> => {
      const visible = rows.filter((a) => actor.role !== "TEAM" ||
        a.requestedById === actor.id || a.assignedApproverId === actor.id);
      const versions = await this.repo.listApprovalVersions(tx, visible.map((a) => a.id));
      const latest = new Map<string, { version: number; sha256: string | null }>();
      for (const v of versions) {
        const cur = latest.get(v.approvalId);
        if (!cur || v.version > cur.version)
          latest.set(v.approvalId, { version: v.version, sha256: v.sha256 });
      }
      return visible.map((a) => this.projectApproval(a, latest.get(a.id) ?? null));
    };
    if (ids === null)
      return this.repo.runner.agency(async (tx) =>
        load(tx, await this.repo.listAllApprovals(tx)));
    const perTenant = await Promise.all(ids.map((id) =>
      this.repo.runner.scoped(id, async (tx) =>
        load(tx, await this.repo.listApprovalsForTenant(tx, id)))));
    return perTenant.flat();
  }
  async createApproval(
    actor: CanonicalActor,
    dto: { clientId: string; subjectType: string; subjectId: string; title: string;
      artefactSha256?: string; fileId?: string; fileVersion?: number;
      assignedApproverId?: string; idempotencyKey?: string },
  ): Promise<Approval> {
    assertAuthz(actor, "approval:read", dto.clientId);
    if (!dto.fileId || !dto.assignedApproverId || !dto.artefactSha256)
      throw validation(
        "Canonical approval creation requires fileId, fileVersion, assignedApproverId and artefactSha256 binding the exact submitted bytes (or use POST /workflows/clients/:tenantId/approvals)",
        "APPROVAL_FIELDS");
    // Linkage truth (R27-A): the artefact file — and the task, when the
    // subject is one — must exist inside THIS tenant. A cross-tenant
    // file id or invented task id must not bind an approval.
    await this.repo.runner.scoped(dto.clientId, async (tx) => {
      if (!(await this.repo.findFile(tx, dto.clientId, dto.fileId!)))
        throw notFoundOpaque();
      if (dto.subjectType === "task" &&
          !(await this.repo.findTask(tx, dto.clientId, dto.subjectId)))
        throw notFoundOpaque();
    });
    const a = await this.content().createApproval(this.wfActor(actor), dto.clientId, {
      fileId: dto.fileId, fileVersion: dto.fileVersion ?? 1,
      sha256: dto.artefactSha256, title: dto.title,
      subjectType: dto.subjectType, subjectId: dto.subjectId,
      assignedApproverId: dto.assignedApproverId,
      idempotencyKey: dto.idempotencyKey,
    });
    return this.projectApprovalFresh(a);
  }
  private async loadApproval(actor: CanonicalActor, id: string): Promise<DbApproval> {
    const row = await this.loadById(actor, id,
      (tx) => this.repo.findApprovalById(tx, id),
      (tx, tenantId) => this.repo.findApproval(tx, tenantId, id));
    assertAuthz(actor, "approval:read", row.tenantId); // R40-A E2
    return row;
  }
  async submitApprovalVersion(
    actor: CanonicalActor, id: string,
    dto: { sha256?: string; fileId?: string; fileVersion?: number; expectedRevision?: number } = {},
  ): Promise<Approval> {
    const existing = await this.loadApproval(actor, id);
    if (!dto.sha256 || dto.expectedRevision === undefined)
      throw validation(
        "Submitting a new approval version requires sha256 of the new bytes and expectedRevision (version lock); a bare resubmit would fake a new version",
        "APPROVAL_FIELDS");
    const a = await this.content().submitApprovalVersion(
      this.wfActor(actor), existing.tenantId, id, {
        sha256: dto.sha256, fileId: dto.fileId,
        fileVersion: dto.fileVersion ?? existing.fileVersion,
        expectedRevision: dto.expectedRevision,
      });
    return this.projectApprovalFresh(a);
  }
  async decideApproval(
    actor: CanonicalActor, id: string,
    dto: { decision: "APPROVED" | "CHANGES_REQUESTED" | "REJECTED";
      expectedVersion: number; expectedRevision: number; decisionNote?: string },
  ): Promise<Approval> {
    const existing = await this.loadApproval(actor, id);
    assertAuthz(actor, "approval:decide", existing.tenantId);
    const a = await this.content().decideApproval(
      this.wfActor(actor), existing.tenantId, id, {
        decision: dto.decision, expectedVersion: dto.expectedVersion,
        expectedRevision: dto.expectedRevision, comment: dto.decisionNote,
      });
    return this.projectApprovalFresh(a);
  }
  async getApprovalOutcome(actor: CanonicalActor, id: string): Promise<unknown> {
    const existing = await this.loadApproval(actor, id);
    return this.content().getApprovalOutcome(this.wfActor(actor), existing.tenantId, id);
  }
  private async projectReport(
    actor: CanonicalActor, r: DbReport,
  ): Promise<Report> {
    const { sections, figureRows } = await this.repo.runner.scoped(r.tenantId, async (tx) => {
      const secs = await this.repo.listReportSections(tx, r.tenantId, r.id);
      return { sections: secs,
        figureRows: await this.repo.listReportSectionFigures(tx, r.tenantId, secs.map((x) => x.id)) };
    });
    const map: Partial<Record<ReportSection, string>> = {};
    const sectionFigures: NonNullable<Report["sectionFigures"]> = {};
    for (const s of sections) {
      const key = s.title as ReportSection;
      const text = typeof s.body === "string" ? s.body
        : s.body && typeof s.body === "object" && typeof (s.body as { text?: unknown }).text === "string"
          ? (s.body as { text: string }).text : null;
      if ((REPORT_SECTIONS as readonly string[]).includes(key) && text !== null)
        map[key] = text;
      const rows = figureRows.filter((f) => f.reportSectionId === s.id)
        .map((f) => ({ metricSnapshotId: f.metricSnapshotId,
          displayedValue: Number(f.displayedValue) }));
      const bodyFigs = s.body && typeof s.body === "object"
        ? (s.body as { figures?: { metricSnapshotId: string; displayedValue: number }[] }).figures
        : undefined;
      const figs = rows.length ? rows : bodyFigs;
      if ((REPORT_SECTIONS as readonly string[]).includes(key) && figs?.length)
        sectionFigures[key] = figs;
    }
    return {
      id: r.id, clientId: r.tenantId, title: r.title,
      status: r.status as ReportStatus, makerId: r.createdById ?? "",
      sections: map,
      ...(Object.keys(sectionFigures).length ? { sectionFigures } : {}),
      verdict: r.verdict ?? undefined,
      badNews: r.badNews ?? undefined, version: r.version, revision: r.version,
      approvedBy: r.approvedById ?? undefined,
      publishedAt: r.publishedAt?.toISOString(),
    };
  }
  async listReports(actor: CanonicalActor): Promise<Report[]> {
    const ids = this.scopedTenantIds(actor);
    const tenantIds = ids ?? (await this.loadTenants(actor)).map((t) => t.id);
    const out: Report[] = [];
    for (const tenantId of tenantIds) {
      if (!decideAuthz(actor, "report:read", tenantId).allow) continue;
      const rows = await this.content().listReports(this.wfActor(actor), tenantId)
        .catch((e: unknown) => {
          if (e instanceof DomainError && e.code === "not_found") return [];
          throw e;
        });
      for (const r of rows) out.push(await this.projectReport(actor, r));
    }
    return out;
  }
  private async loadReport(actor: CanonicalActor, id: string): Promise<DbReport> {
    const row = await this.loadById(actor, id,
      (tx) => this.repo.findReportById(tx, id),
      (tx, tenantId) => this.repo.findReport(tx, tenantId, id));
    // Re-read through the content service so visibility law (client
    // published-only, Admin none) is applied exactly once.
    return this.content().getReport(this.wfActor(actor), row.tenantId, id);
  }
  async getReport(actor: CanonicalActor, id: string): Promise<Report> {
    return this.projectReport(actor, await this.loadReport(actor, id));
  }
  async createReport(
    actor: CanonicalActor,
    dto: { clientId: string; title: string; sections?: Partial<Record<ReportSection, string>>;
      sectionFigures?: Report["sectionFigures"];
      sectionLabels?: Partial<Record<ReportSection, { source: string; attributionWindow: string; lastSyncAt: string }>>;
      verdict?: string; badNews?: string; periodStart?: string; periodEnd?: string;
      source?: string; lastSyncAt?: string },
  ): Promise<Report> {
    assertAuthz(actor, "report:staff", dto.clientId);
    if (!dto.periodStart || !dto.periodEnd || !dto.source || !dto.lastSyncAt)
      throw validation(
        "Canonical report creation requires periodStart, periodEnd, source and lastSyncAt (freshness is derived, never caller-typed as live); or use POST /workflows/clients/:tenantId/reports",
        "REPORT_FIELDS");
    const r = await this.content().createReport(this.wfActor(actor), dto.clientId, {
      title: dto.title, periodStart: dto.periodStart, periodEnd: dto.periodEnd,
      source: dto.source, lastSyncAt: dto.lastSyncAt,
    });
    if (dto.sections || dto.sectionFigures)
      await this.updateReport(actor, r.id, {
        sections: dto.sections, sectionFigures: dto.sectionFigures,
        sectionLabels: dto.sectionLabels,
      });
    return this.getReport(actor, r.id);
  }
  async updateReport(
    actor: CanonicalActor, id: string,
    dto: { sections?: Partial<Record<ReportSection, string>>;
      sectionFigures?: Report["sectionFigures"];
      sectionLabels?: Partial<Record<ReportSection, { source: string; attributionWindow: string; lastSyncAt: string }>>;
      verdict?: string; badNews?: string; expectedRevision?: number },
  ): Promise<Report> {
    const existing = await this.loadReport(actor, id);
    if (dto.expectedRevision !== undefined && dto.expectedRevision !== existing.version)
      throw conflict("Stale revision", "STALE_VERSION");
    const entries = Object.entries(dto.sections ?? {})
      .filter(([, v]) => typeof v === "string");
    // R38-B (C-19): figures for a section with no body entry still
    // upsert that section (empty text) so canonical KPI sections can
    // be tied; labels ride along for the KPI label gate.
    for (const key of Object.keys(dto.sectionFigures ?? {}))
      if (!entries.some(([k]) => k === key)) entries.push([key, ""]);
    for (let i = 0; i < entries.length; i++) {
      const [key, body] = entries[i];
      const kindMap: Record<string, string> = {
        summary: "SUMMARY", performance: "KPI", content: "NARRATIVE",
        ads: "KPI", insights: "NARRATIVE", nextSteps: "NEXT_STEPS",
      };
      const labels = dto.sectionLabels?.[key as ReportSection];
      await this.content().upsertReportSection(this.wfActor(actor), existing.tenantId, id, {
        kind: (kindMap[key] ?? "NARRATIVE") as never, title: key, body, sortOrder: i,
        figures: dto.sectionFigures?.[key as ReportSection],
        source: labels?.source, attributionWindow: labels?.attributionWindow,
        lastSyncAt: labels?.lastSyncAt,
      });
    }
    if (dto.verdict !== undefined || dto.badNews !== undefined) {
      if (!dto.verdict || !dto.badNews)
        throw validation("verdict and badNews are set together (substance gate)", "REPORT_FIELDS");
      await this.content().setReportVerdict(this.wfActor(actor), existing.tenantId, id, {
        verdict: dto.verdict, badNews: dto.badNews,
      });
    }
    return this.getReport(actor, id);
  }
  async submitReport(actor: CanonicalActor, id: string): Promise<Report> {
    const existing = await this.loadReport(actor, id);
    const r = await this.content().transitionReport(
      this.wfActor(actor), existing.tenantId, id, "IN_REVIEW");
    return this.projectReport(actor, r);
  }
  async approveReport(
    actor: CanonicalActor, id: string, expectedVersion: number,
  ): Promise<Report> {
    const existing = await this.loadReport(actor, id);
    if (expectedVersion !== existing.version)
      throw conflict("Stale report version", "STALE_VERSION");
    const r = await this.content().transitionReport(
      this.wfActor(actor), existing.tenantId, id, "APPROVED");
    return this.projectReport(actor, r);
  }
  async publishReport(actor: CanonicalActor, id: string): Promise<Report> {
    const existing = await this.loadReport(actor, id);
    assertAuthz(actor, "report:publish", existing.tenantId);
    const r = await this.content().transitionReport(
      this.wfActor(actor), existing.tenantId, id, "PUBLISHED");
    return this.projectReport(actor, r);
  }

  // ---- files / agreements / settings / audit ----
  async listFiles(actor: CanonicalActor): Promise<FileMeta[]> {
    if (actor.role === "CLIENT")
      return this.notConnected("Client file list",
        "DB File has no client-visibility column, so client-visible files cannot be distinguished from internal ones (Team B schema need: File.visibility + uploadedById)");
    // R39-C: file metadata enumeration is assigned-only for AM/Team
    // (merged accessible scope includes break-glass tenants; absent
    // assigned list fails closed to none). Agency-wide unchanged.
    const ids = isAgencyWide(actor) ? null
      : [...(actor.assignedTenantIds ?? [])]
        .filter((id) => decideAuthz(actor, "file:read", id).allow);
    const rows = ids === null
      ? await this.repo.runner.agency((tx) => this.repo.listAllFiles(tx))
      : (await Promise.all(ids.map((id) =>
          this.repo.runner.scoped(id, (tx) => this.repo.listFilesForTenant(tx, id))))).flat();
    return rows.map((f) => ({
      id: f.id, clientId: f.tenantId, name: f.displayName,
      mime: f.mimeType ?? undefined, sizeBytes: f.sizeBytes ?? undefined,
      visibility: "UNKNOWN_SETUP_PENDING" as const,
    }));
  }
  async createFile(actor: CanonicalActor): Promise<never> {
    if (actor.role === "CLIENT") throw forbidden("Clients cannot upload file metadata here");
    return this.notConnected("File creation",
      "no object storage is connected and a fabricated s3Key would be a false claim (D-28); upload lands with presigned storage");
  }
  private projectAgreement(c: DbContract): Agreement {
    return { id: c.id, clientId: c.tenantId, status: c.status as AgreementStatus };
  }
  async listAgreements(actor: CanonicalActor): Promise<Agreement[]> {
    const ids = this.scopedTenantIds(actor);
    const tenantIds = ids ?? (await this.loadTenants(actor)).map((t) => t.id);
    const out: Agreement[] = [];
    for (const tenantId of tenantIds) {
      if (!decideAuthz(actor, "agreement:read", tenantId).allow) continue;
      const rows = await this.repo.runner.scoped(tenantId, (tx) =>
        this.repo.listContracts(tx, tenantId));
      out.push(...rows.map((c) => this.projectAgreement(c)));
    }
    return out;
  }
  async createAgreement(
    actor: CanonicalActor,
    dto: { clientId: string; title: string; amount?: number;
      startDate?: string; endDate?: string; documentUrl?: string },
  ): Promise<Agreement> {
    assertAuthz(actor, "agreement:write", dto.clientId);
    if (dto.amount !== undefined)
      throw validation("amount is not stored on Contract — money truth lives in retainers/workflows", "MONEY_FIELD");
    if (!dto.startDate || !dto.endDate)
      throw validation(
        "Canonical agreement (Contract) creation requires startDate and endDate; title alone cannot be stored (no title column)",
        "AGREEMENT_FIELDS");
    const c = await this.lifecycle().createContract(this.wfActor(actor), dto.clientId, {
      startDate: dto.startDate, endDate: dto.endDate, documentUrl: dto.documentUrl,
    });
    return this.projectAgreement(c);
  }
  async transitionAgreement(
    actor: CanonicalActor, id: string, to: AgreementStatus,
  ): Promise<Agreement> {
    const existing = await this.loadById(actor, id,
      (tx) => this.repo.findContractById(tx, id),
      (tx, tenantId) => this.repo.findContract(tx, tenantId, id));
    assertAuthz(actor, "agreement:write", existing.tenantId);
    if (to === "SIGNED")
      return this.notConnected("Marking an agreement SIGNED",
        "signature requires provider proof (D-33); a staff click is not a signature — use the workflows contract flow with signatureProof");
    const flow: Record<string, string[]> = {
      DRAFT: ["SENT", "VOID"], SENT: ["EXPIRED", "VOID"],
      SIGNED: ["ACTIVE", "VOID"], ACTIVE: ["EXPIRING", "TERMINATED"],
      EXPIRING: ["RENEWED", "EXPIRED", "TERMINATED"], RENEWED: ["ACTIVE", "TERMINATED"],
      EXPIRED: ["VOID"], TERMINATED: [], VOID: [],
    };
    if (!(flow[existing.status] ?? []).includes(to))
      throw conflict(`Invalid agreement transition ${existing.status} -> ${to}`, "INVALID_TRANSITION");
    return this.repo.runner.scoped(existing.tenantId, async (tx) => {
      const ok = await this.repo.updateContract(tx, existing.tenantId, id, existing.version,
        { status: to as never });
      if (!ok) throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION");
      await this.repo.appendAudit(tx, actor as never, "agreement.transition", {
        tenantId: existing.tenantId, targetType: "Contract", targetId: id,
        detail: { from: existing.status, to },
      });
      return this.projectAgreement((await this.repo.findContract(tx, existing.tenantId, id))!);
    });
  }
  async getSettings(actor: CanonicalActor): Promise<Setting[]> {
    assertAuthz(actor, "settings:read");
    const rows = await this.repo.runner.agency((tx) => this.repo.listAgencySettings(tx));
    // R40-A E3: non-SA sees allowlisted keys only (values are
    // SA-written arbitrary JSON and may hold secrets).
    const visible = actor.role === "SUPER_ADMIN" ? rows
      : rows.filter((s) => STAFF_READABLE_SETTING_KEYS.includes(s.key));
    return visible.map((s) => ({
      key: s.key, value: s.value, updatedBy: s.updatedById ?? "",
      updatedAt: s.updatedAt.toISOString(),
    }));
  }
  async updateSetting(
    actor: CanonicalActor, dto: { key: string; value: unknown },
  ): Promise<Setting> {
    assertAuthz(actor, "settings:write");
    if (!dto.key?.trim()) throw validation("key is required", "REQUIRED");
    return this.repo.runner.agency(async (tx) => {
      const row = await this.repo.upsertAgencySetting(tx, dto.key, dto.value, actor.id);
      await this.repo.appendAudit(tx, actor as never, "settings.update", {
        targetType: "Setting", targetId: row.id, detail: { key: dto.key },
      });
      return {
        key: row.key, value: row.value, updatedBy: actor.id,
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  }
  async listAudit(actor: CanonicalActor): Promise<AuditEvent[]> {
    assertAuthz(actor, "audit:read");
    const rows = await this.repo.runner.agency((tx) => this.repo.listAuditLog(tx));
    return rows.map((r, i) => ({
      id: r.id, seq: rows.length - i, at: r.createdAt.toISOString(),
      actorId: r.actorId, action: r.action,
      entityType: r.targetType ?? "", entityId: r.targetId ?? "",
      details: (r.detail as Record<string, unknown> | null) ?? {},
    }));
  }
}
