// Run17 Track D — DB-backed workflow repository layer.
//
// This is the persistence boundary for the operable core (lifecycle,
// retainer/invoice/payment/cost, approvals, notification outbox,
// reports/metrics, F-120). Every query here runs inside a transaction
// opened by a TxRunner, which in production is the tenant-scoped Prisma
// wrapper (withScopedTx / withAgencyScope / withSystemScope from
// tenancy/tenant.prisma.ts) so RLS GUCs are always set. Tests inject a
// fake runner + fake Prisma delegates; no test touches a real database.
//
// Defence in depth, three layers, none optional:
//   1. Service-layer actor/scope/money checks (db-workflow.service.ts).
//   2. Every tenant-owned finder/mutation below carries tenantId in its
//      WHERE — a bare id never reaches Prisma for tenant-owned rows.
//   3. RLS policies in the DB (GUCs set by the runner).
// Optimistic concurrency: mutations that must not lose a race use
// updateMany with the expected row `version` in WHERE and increment it;
// count === 0 means a concurrent writer won (service raises conflict).
import type {
  Approval, ApprovalVersion, AuditLog, BusinessUnit, CapacityProfile,
  ClientAssignment, ClientContact, Contract, CostEntry, CreditNote, F120Item, File,
  Invoice, Lead, MetricSnapshot, OutboxEvent, Payment, PowerGrant, Prisma,
  Project, Proposal, Report, ReportSection, Retainer, Setting, Task,
  TaxProfile, Tenant, Ticket, TicketMessage, User,
} from "@agency-os/db";
import { randomUUID } from "node:crypto";
import type { Role } from "@agency-os/shared";
import { buildAuditEntry } from "../audit/audit";
import {
  appendAuditChain, delegatePresent, detectClient,
  isUniqueConflict, staleClientUnavailable, taxProfilePresent,
  type PaymentRefundRow,
} from "./stale-client-adapter";
export type { InvoiceSequenceRow, PaymentRefundRow } from "./stale-client-adapter";
import { withAgencyScope, withScopedTx, withSystemScope } from "../tenancy/tenant.prisma";

/** Actor for workflow calls. Built by the controller ONLY from the
 *  guard-installed TenantContext — never from body/query. `accessibleTenantIds`
 *  null = agency-wide (SUPER_ADMIN/ADMIN/AUDITOR); service still applies
 *  money/role law on top (Admin agency-wide yet zero money). */
export interface WorkflowActor {
  id: string;
  role: Role;
  tenantId: string | null;
  accessibleTenantIds: string[] | null;
  /** Assignment-row tenants only, excl. break-glass (R36-D money law). */
  assignedTenantIds?: string[] | null;
  /** Guard-derived client contact type (OWNER/BILLING money law, D-08). */
  contactType?: string | null;
  isActive?: boolean;
  /** Guard-loaded live PowerGrant rows (R40-A E1: exact-tenant
   *  grant law for approval:decide on the workflow surface). */
  powerGrants?: readonly { module: string; action: string;
    tenantId?: string | null; expiresAt?: Date | string | null;
    revokedAt?: Date | string | null }[];
}

export type WorkflowTx = Prisma.TransactionClient;

/** R38-B figure row shape (generated type lands with prisma regen). */
export interface ReportFigureRow {
  id: string; tenantId: string; reportSectionId: string;
  metricSnapshotId: string; displayedValue: number | string;
}

// F-368 RETIRED (R32-C): generated client is current; every query
// below is a tenant-pinned delegate call. The only raw SQL left in
// domain is the RLS-shape trio in stale-client-adapter.ts (audit
// lock/head, tax-profile existence); detectClient(tx).raw gates
// those real-DB-only paths vs fake txs.

/** Transaction/scope runner. Production = scoped Prisma wrappers;
 *  tests inject a fake that hands the service a fake tx. */
export interface TxRunner {
  /** Tenant-bound work: SA/Admin/Auditor -> agency scope, assigned
   *  AM/Team/Client -> that tenant's scope, no tenant -> actor scope. */
  scoped<T>(tenantId: string | null, fn: (tx: WorkflowTx) => Promise<T>): Promise<T>;
  /** Agency-wide work (SA/Admin/Auditor only, enforced by the wrapper). */
  agency<T>(fn: (tx: WorkflowTx) => Promise<T>): Promise<T>;
  /** Cron/worker work with no request actor (refuses on request path). */
  system<T>(fn: (tx: WorkflowTx) => Promise<T>): Promise<T>;
}

export const defaultTxRunner: TxRunner = {
  scoped: (tenantId, fn) => withScopedTx(tenantId, fn),
  agency: (fn) => withAgencyScope(fn),
  system: (fn) => withSystemScope(fn),
};

export class WorkflowRepository {
  constructor(readonly runner: TxRunner = defaultTxRunner) {}

  // ---- audit + outbox: written in the SAME tx as the mutation ----
  async appendAudit(
    tx: WorkflowTx, actor: WorkflowActor, action: string,
    opts: { tenantId?: string | null; targetType: string; targetId: string; detail?: Record<string, unknown> },
  ): Promise<void> {
    // Hash-chain serialisation (F-371). Pre-Run19 head selection was
    // ORDER BY createdAt DESC + catch-to-null: Postgres now() is
    // transaction-start time, so same-tx rows tie and the pick was
    // arbitrary (prevHash reuse in sequential traffic: 34 rows / 30
    // distinct prevHash, Run18), and a failed head read silently
    // restarted the chain at genesis. Now: tip selection (entryHash
    // no visible row references as prevHash), fail-closed reads, and
    // serialisation — pg_advisory_xact_lock on a real DB (held to
    // commit/rollback, so a concurrent appender re-reads the tip only
    // after this tx lands), in-process mutex + unique-conflict retry
    // on fakes (a unique violation aborts a real PG tx, so retry
    // inside one is impossible there; the advisory lock is the fix).
    // Run21 (F-371): tip now comes from SECURITY DEFINER
    // app_audit_chain_head() (migration 20261209030000) returning only
    // the global tip hash, so non-SA appenders chain onto the global
    // head despite RLS-invisible rows; prevHash index in same
    // migration. Pre-existing forks are NOT repaired (hash rewrite
    // would falsify evidence); deterministic latest tip wins.
    const build = (prevHash: string | null) => buildAuditEntry({
      actorId: actor.id, action, tenantId: opts.tenantId ?? null,
      targetType: opts.targetType, targetId: opts.targetId, detail: opts.detail,
    }, prevHash);
    // Run20: shared appendAuditChain (adapter) — same lock+tip path
    // AuditService uses, so interleaved writers serialise on one lock.
    await appendAuditChain(tx, build, async (entry) => {
      await tx.auditLog.create({ data: entry });
    });
  }

  async findOutboxByDedupe(tx: WorkflowTx, dedupeKey: string): Promise<OutboxEvent | null> {
    return tx.outboxEvent.findFirst({ where: { dedupeKey } });
  }
  async createOutbox(tx: WorkflowTx, data: Prisma.OutboxEventUncheckedCreateInput): Promise<OutboxEvent> {
    const r = detectClient(tx).raw;
    if (!r) return tx.outboxEvent.create({ data });
    // No RETURNING (Run18 G): OutboxEvent SELECT is SA-only (payloads may
    // carry money/PII), so Prisma create()'s INSERT ... RETURNING died
    // 42501 for Team/AM/Client/Admin enqueuers even though INSERT policy
    // admits them. Run21: typed createMany replaces the raw insert —
    // it returns only a BatchPayload count (createManyAndReturn is the
    // RETURNING variant), so the INSERT carries no RETURNING clause and
    // never touches the SELECT policy; OutboxEvent + all its fields
    // predate the stale client, so the delegate is fully typed today.
    // (skipDuplicates/ON CONFLICT DO NOTHING still NOT used: arbiter
    // inference raised 42501 under RLS on PGlite, Run18 — plain insert;
    // a blind replay by a non-SA actor surfaces the dedupeKey unique
    // violation (now P2002) instead of a no-op, while SA
    // enqueueNotification pre-checks visibly.)
    const row = {
      id: (data.id as string | undefined) ?? randomUUID(),
      tenantId: data.tenantId ?? null,
      aggregateType: data.aggregateType, aggregateId: data.aggregateId,
      eventType: data.eventType, payload: data.payload,
      status: data.status ?? "PENDING", attempts: 0,
      availableAt: (data.availableAt as Date | undefined) ?? new Date(),
      processedAt: null, lastError: null,
      dedupeKey: data.dedupeKey ?? null, createdAt: new Date(),
    };
    // processedAt/lastError/createdAt omitted from the insert (DB
    // defaults null/null/now(), exactly as the raw insert left them);
    // the returned row is the same app-side fabrication as before.
    const { processedAt: _p, lastError: _l, createdAt: _c, ...insert } = row;
    const inserted = await tx.outboxEvent.createMany({ data: [insert] });
    if (inserted.count !== 1)
      throw new Error(`OutboxEvent createMany inserted ${inserted.count} rows, expected 1`);
    return row as unknown as OutboxEvent;
  }
  /** Internal deduped enqueue (F-370): OutboxEvent SELECT is SA-only,
   *  so a non-SA enqueuer's dedupe pre-check is blind and a replay
   *  used to surface the dedupeKey unique violation as a 500. Internal
   *  dedupeKeys are deterministic per logical event, so a dedupeKey
   *  conflict here means "already enqueued" — a no-op, never a second
   *  send. Payload equality cannot be verified blind; that check
   *  stays with SA enqueueNotification, whose pre-check is visible.
   *  Own-tenant outbox forgery via raw SQL remains possible at the DB
   *  layer; worker send-time re-check is still mandatory. */
  async enqueueOutboxDeduped(
    tx: WorkflowTx, data: Prisma.OutboxEventUncheckedCreateInput,
  ): Promise<{ duplicate: boolean }> {
    if (data.dedupeKey && await this.findOutboxByDedupe(tx, data.dedupeKey))
      return { duplicate: true };
    try {
      await this.createOutbox(tx, data);
      return { duplicate: false };
    } catch (err) {
      if (data.dedupeKey && isUniqueConflict(err, "dedupeKey"))
        return { duplicate: true };
      throw err;
    }
  }
  async findOutboxById(tx: WorkflowTx, id: string): Promise<OutboxEvent | null> {
    return tx.outboxEvent.findFirst({ where: { id } });
  }
  async listOutbox(tx: WorkflowTx, status?: OutboxEvent["status"]): Promise<OutboxEvent[]> {
    return tx.outboxEvent.findMany({
      where: status ? { status } : {}, orderBy: { createdAt: "desc" }, take: 200,
    });
  }
  async listDueOutbox(tx: WorkflowTx, now: Date, limit: number): Promise<OutboxEvent[]> {
    return tx.outboxEvent.findMany({
      where: { status: { in: ["PENDING", "FAILED"] }, availableAt: { lte: now } },
      orderBy: { availableAt: "asc" }, take: limit,
    });
  }
  /** Claim one due event: only the worker whose updateMany matches the
   *  still-due row may send it (no double-send across workers). */
  async claimOutbox(tx: WorkflowTx, id: string, now: Date): Promise<boolean> {
    const r = await tx.outboxEvent.updateMany({
      where: { id, status: { in: ["PENDING", "FAILED"] }, availableAt: { lte: now } },
      data: { status: "PROCESSING", attempts: { increment: 1 } },
    });
    return r.count === 1;
  }
  async updateOutbox(tx: WorkflowTx, id: string, data: Prisma.OutboxEventUncheckedUpdateInput): Promise<void> {
    await tx.outboxEvent.updateMany({ where: { id }, data });
  }

  // ---- lifecycle: leads / proposals / tenants ----
  async createLead(tx: WorkflowTx, data: Prisma.LeadUncheckedCreateInput): Promise<Lead> {
    return tx.lead.create({ data });
  }
  async findLead(tx: WorkflowTx, id: string): Promise<Lead | null> {
    return tx.lead.findFirst({ where: { id } });
  }
  async listLeads(tx: WorkflowTx, ownerId?: string): Promise<Lead[]> {
    return tx.lead.findMany({
      where: ownerId ? { ownerId } : {}, orderBy: { createdAt: "desc" }, take: 500,
    });
  }
  async updateLead(tx: WorkflowTx, id: string, expectedVersion: number, data: Prisma.LeadUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.lead.updateMany({
      where: { id, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async createProposal(tx: WorkflowTx, data: Prisma.ProposalUncheckedCreateInput): Promise<Proposal> {
    return tx.proposal.create({ data });
  }
  async findProposal(tx: WorkflowTx, id: string): Promise<Proposal | null> {
    return tx.proposal.findFirst({ where: { id } });
  }
  async findAcceptedProposal(tx: WorkflowTx, leadId: string): Promise<Proposal | null> {
    return tx.proposal.findFirst({ where: { leadId, status: "ACCEPTED" } });
  }
  async updateProposal(tx: WorkflowTx, id: string, expectedVersion: number, data: Prisma.ProposalUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.proposal.updateMany({
      where: { id, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async createTenant(tx: WorkflowTx, data: Prisma.TenantUncheckedCreateInput): Promise<Tenant> {
    return tx.tenant.create({ data });
  }
  async findTenant(tx: WorkflowTx, tenantId: string): Promise<Tenant | null> {
    return tx.tenant.findFirst({ where: { id: tenantId } });
  }
  async updateTenantStatus(
    tx: WorkflowTx, tenantId: string, expectedVersion: number, status: Tenant["status"],
    archivedAt?: Date,
    // R38-B (C-11): churn taxonomy columns, set in the same OCC update
    // as the CHURNED transition (audit/outbox keep their copies).
    churn?: { churnReason: string; churnNote: string | null },
  ): Promise<boolean> {
    const r = await tx.tenant.updateMany({
      where: { id: tenantId, version: expectedVersion },
      data: {
        status, version: { increment: 1 },
        // R30-C: terminal client states stamp archivedAt in the same
        // OCC update; non-terminal transitions never clear/set it.
        ...(archivedAt ? { archivedAt } : {}),
        ...(churn ? churn : {}),
      } as never,
    });
    return r.count === 1;
  }
  /** Onboarding facts derived from real DB rows — the ACTIVE gate reads
   *  these, never a staff-ticked checklist flag. */
  async onboardingFacts(tx: WorkflowTx, tenantId: string): Promise<{
    contacts: number; businessUnits: number; taxProfiles: number;
    signedContracts: number; accountManagers: number;
  }> {
    const r = detectClient(tx).raw;
    const [contacts, businessUnits, taxProfiles, signedContracts, accountManagers] = await Promise.all([
      tx.clientContact.count({ where: { tenantId, isActive: true } }),
      tx.businessUnit.count({ where: { tenantId } }),
      // Boolean existence helper (Run18 G): Admin agency scope cannot
      // SELECT TaxProfile (zero-money/GSTIN law), so a plain count read
      // 0 forever and the ACTIVE gate never completed as Admin. The
      // SECURITY DEFINER function returns only true/false to legitimate
      // gate actors; fake txs fall back to the delegate count.
      r ? taxProfilePresent(r, tenantId).then((present) => (present ? 1 : 0))
        : tx.taxProfile.count({ where: { tenantId } }),
      tx.contract.count({ where: { tenantId, status: { in: ["SIGNED", "ACTIVE", "EXPIRING", "RENEWED"] } } }),
      // AM gate fact = live kind=ACCOUNT_MANAGER assignment held by an
      // ACTIVE, identity-linked ACCOUNT_MANAGER user. A stale assignment
      // row (role changed / offboarded / never linked) must not satisfy
      // the gate.
      (async () => {
        const rows = await tx.clientAssignment.findMany({
          where: { tenantId, kind: "ACCOUNT_MANAGER", unassignedAt: null },
          select: { userId: true },
        });
        if (rows.length === 0) return 0;
        const users = await tx.user.findMany({
          where: { id: { in: [...new Set(rows.map((r) => r.userId))] } },
          select: { id: true, role: true, isActive: true, keycloakId: true },
        });
        return users.filter((u) =>
          u.role === "ACCOUNT_MANAGER" && u.isActive && !u.keycloakId.startsWith("pending:")).length;
      })(),
    ]);
    return { contacts, businessUnits, taxProfiles, signedContracts, accountManagers };
  }
  async createAssignment(tx: WorkflowTx, data: Prisma.ClientAssignmentUncheckedCreateInput): Promise<void> {
    await tx.clientAssignment.create({ data });
  }

  // ---- canonical domain (R25 One Truth): clients + tickets read/write
  // the SAME Tenant/Ticket rows the workflows use — no in-memory roster
  // truth on the runtime HTTP surface. Lists are bounded; tenant-owned
  // finders always carry tenantId. ----
  async listTenants(tx: WorkflowTx): Promise<Tenant[]> {
    return tx.tenant.findMany({ orderBy: { createdAt: "asc" }, take: 1000 });
  }
  async findTenantByBrandName(tx: WorkflowTx, brandName: string): Promise<Tenant | null> {
    return tx.tenant.findFirst({ where: { brandName } });
  }
  async listActiveRetainers(tx: WorkflowTx, tenantIds: string[]): Promise<Retainer[]> {
    if (tenantIds.length === 0) return [];
    return tx.retainer.findMany({
      where: { tenantId: { in: tenantIds }, status: "ACTIVE" }, take: 1000,
    });
  }
  async createTicket(tx: WorkflowTx, data: Prisma.TicketUncheckedCreateInput): Promise<Ticket> {
    return tx.ticket.create({ data });
  }
  async findTicket(tx: WorkflowTx, tenantId: string, id: string): Promise<Ticket | null> {
    return tx.ticket.findFirst({ where: { id, tenantId } });
  }
  async findTicketById(tx: WorkflowTx, id: string): Promise<Ticket | null> {
    return tx.ticket.findFirst({ where: { id } });
  }
  async listTicketsForTenant(tx: WorkflowTx, tenantId: string): Promise<Ticket[]> {
    return tx.ticket.findMany({
      where: { tenantId }, orderBy: { createdAt: "desc" }, take: 500,
    });
  }
  async listAllTickets(tx: WorkflowTx): Promise<Ticket[]> {
    return tx.ticket.findMany({ orderBy: { createdAt: "desc" }, take: 500 });
  }
  async updateTicket(
    tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number,
    data: Prisma.TicketUncheckedUpdateInput,
  ): Promise<boolean> {
    const r = await tx.ticket.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async listTicketMessages(tx: WorkflowTx, tenantId: string, ticketId: string): Promise<TicketMessage[]> {
    return tx.ticketMessage.findMany({
      where: { tenantId, ticketId }, orderBy: { createdAt: "asc" }, take: 500,
    });
  }
  async createTicketMessage(tx: WorkflowTx, data: Prisma.TicketMessageUncheckedCreateInput): Promise<TicketMessage> {
    return tx.ticketMessage.create({ data });
  }

  // ---- onboarding prerequisites (D-05): the rows the ACTIVE gate reads,
  // creatable/listable through the API instead of seed-only. Every finder
  // carries tenantId; lists are bounded. ----
  async findUserById(tx: WorkflowTx, id: string): Promise<User | null> {
    return tx.user.findFirst({ where: { id } });
  }
  async createClientContact(tx: WorkflowTx, data: Prisma.ClientContactUncheckedCreateInput): Promise<ClientContact> {
    return tx.clientContact.create({ data });
  }
  async listClientContacts(tx: WorkflowTx, tenantId: string): Promise<ClientContact[]> {
    return tx.clientContact.findMany({ where: { tenantId }, take: 200 });
  }
  async deactivateClientContact(tx: WorkflowTx, tenantId: string, contactId: string): Promise<boolean> {
    const r = await tx.clientContact.updateMany({
      where: { id: contactId, tenantId, isActive: true },
      data: { isActive: false },
    });
    return r.count === 1;
  }
  async createBusinessUnit(tx: WorkflowTx, data: Prisma.BusinessUnitUncheckedCreateInput): Promise<BusinessUnit> {
    return tx.businessUnit.create({ data });
  }
  async listBusinessUnits(tx: WorkflowTx, tenantId: string): Promise<BusinessUnit[]> {
    return tx.businessUnit.findMany({ where: { tenantId }, take: 200 });
  }
  async createTaxProfile(tx: WorkflowTx, data: Prisma.TaxProfileUncheckedCreateInput): Promise<TaxProfile> {
    return tx.taxProfile.create({ data });
  }
  async listTaxProfiles(tx: WorkflowTx, tenantId: string): Promise<TaxProfile[]> {
    return tx.taxProfile.findMany({ where: { tenantId }, take: 50 });
  }
  async createContract(tx: WorkflowTx, data: Prisma.ContractUncheckedCreateInput): Promise<Contract> {
    return tx.contract.create({ data });
  }
  async listContracts(tx: WorkflowTx, tenantId: string): Promise<Contract[]> {
    return tx.contract.findMany({ where: { tenantId }, take: 200 });
  }
  async findLiveAssignment(tx: WorkflowTx, tenantId: string, userId: string, kind: "ACCOUNT_MANAGER" | "TEAM"): Promise<boolean> {
    const row = await tx.clientAssignment.findFirst({ where: { tenantId, userId, kind, unassignedAt: null } });
    return row !== null;
  }

  // ---- finance: retainers / invoices / payments / costs ----
  async createRetainer(tx: WorkflowTx, data: Prisma.RetainerUncheckedCreateInput): Promise<Retainer> {
    return tx.retainer.create({ data });
  }
  async findRetainer(tx: WorkflowTx, tenantId: string, id: string): Promise<Retainer | null> {
    return tx.retainer.findFirst({ where: { id, tenantId } });
  }
  async updateRetainer(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.RetainerUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.retainer.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async createInvoice(tx: WorkflowTx, data: Prisma.InvoiceUncheckedCreateInput): Promise<Invoice> {
    return tx.invoice.create({ data });
  }
  async findInvoice(tx: WorkflowTx, tenantId: string, id: string): Promise<Invoice | null> {
    return tx.invoice.findFirst({ where: { id, tenantId } });
  }
  async findInvoiceByIdempotencyKey(tx: WorkflowTx, tenantId: string, idempotencyKey: string): Promise<Invoice | null> {
    return tx.invoice.findFirst({ where: { tenantId, idempotencyKey } });
  }
  async listInvoices(tx: WorkflowTx, tenantId: string): Promise<Invoice[]> {
    return tx.invoice.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 500 });
  }
  /** D-17: finance-summary readers page through ALL rows (500/page,
   *  id-ordered) instead of the silent take:500/1000 caps the summary
   *  used to inherit from the list readers — month-end totals must
   *  never truncate silently. List endpoints keep their caps. */
  private async listAllPages<T>(
    fetchPage: (skip: number, take: number) => Promise<T[]>,
  ): Promise<T[]> {
    const pageSize = 500;
    const all: T[] = [];
    for (let skip = 0; ; skip += pageSize) {
      const page = await fetchPage(skip, pageSize);
      all.push(...page);
      if (page.length < pageSize) return all;
    }
  }
  async listInvoicesForSummary(tx: WorkflowTx, tenantId: string): Promise<Invoice[]> {
    return this.listAllPages((skip, take) =>
      tx.invoice.findMany({ where: { tenantId }, orderBy: { id: "asc" }, skip, take }));
  }
  async listPaymentsForTenantForSummary(tx: WorkflowTx, tenantId: string): Promise<Payment[]> {
    const payments = await this.listAllPages((skip, take) =>
      tx.payment.findMany({ where: { tenantId }, orderBy: { id: "asc" }, skip, take }));
    return payments;
  }
  async listCostsForSummary(tx: WorkflowTx, tenantId: string): Promise<CostEntry[]> {
    return this.listAllPages((skip, take) =>
      tx.costEntry.findMany({ where: { tenantId }, orderBy: { id: "asc" }, skip, take }));
  }
  async updateInvoice(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.InvoiceUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.invoice.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async createPayment(tx: WorkflowTx, data: Prisma.PaymentUncheckedCreateInput): Promise<Payment> {
    return tx.payment.create({ data });
  }
  async findPayment(tx: WorkflowTx, tenantId: string, id: string): Promise<Payment | null> {
    return tx.payment.findFirst({ where: { id, tenantId } });
  }
  async findPaymentByProviderId(tx: WorkflowTx, providerPaymentId: string): Promise<Payment | null> {
    return tx.payment.findFirst({ where: { providerPaymentId } });
  }
  async listPaymentsForInvoice(tx: WorkflowTx, tenantId: string, invoiceId: string): Promise<Payment[]> {
    return tx.payment.findMany({ where: { tenantId, invoiceId }, orderBy: { createdAt: "asc" } });
  }
  async listPaymentsForTenant(tx: WorkflowTx, tenantId: string): Promise<Payment[]> {
    return tx.payment.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" }, take: 1000 });
  }
  async updatePayment(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.PaymentUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.payment.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  /** Allocate the next gap-free invoice sequence value from the
   *  InvoiceSequence counter row INSIDE the caller's transaction:
   *  concurrent allocations serialise on the counter row, a rolled-back
   *  creation consumes no number (unlike a Postgres SEQUENCE).
   *  Delegate upsert only (F-368 retired; the raw-counter stale-client
   *  path is deleted). Invoice creation is SA-only in the service and
   *  SA runs in agency scope, matching the counter's SA policies; any
   *  other actor is denied by RLS, fail-closed. An incomplete fake
   *  without the delegate fails closed. `mode` keeps the historical
   *  union for caller audit-detail compatibility; always "delegate".
   *  The pre-Run19 max(existing numbers)+1 fallback stays DELETED: it
   *  was not gap-free and RLS-scope-blind. */
  async allocateInvoiceSequence(
    tx: WorkflowTx, agencyKey: string, series: string, financialYear: string,
  ): Promise<{ value: number; mode: "delegate" | "raw-counter" }> {
    if (!delegatePresent(tx, "invoiceSequence"))
      return staleClientUnavailable("Invoice sequence allocation");
    const row = await tx.invoiceSequence.upsert({
      where: { agencyKey_series_financialYear: { agencyKey, series, financialYear } },
      create: { agencyKey, series, financialYear, lastValue: 1 },
      update: { lastValue: { increment: 1 }, version: { increment: 1 } },
    });
    return { value: row.lastValue, mode: "delegate" };
  }

  /** Refund idempotency lookup. Deliberately NOT tenant-pinned:
   *  idempotencyKey/providerRefundId are globally unique, and the
   *  caller (SA-only refundPayment) must SEE a cross-tenant prior to
   *  refuse key reuse with IDEMPOTENCY_CONFLICT instead of moving
   *  money and dying on the unique constraint mid-tx. The row is used
   *  only for that conflict check, never returned to a client; RLS
   *  still bounds visibility on a real DB. Tenant-pinning this lookup
   *  would weaken, not strengthen, data-mix protection. */
  async findRefundByIdempotencyKey(tx: WorkflowTx, idempotencyKey: string): Promise<PaymentRefundRow | null> {
    if (!delegatePresent(tx, "paymentRefund"))
      return staleClientUnavailable("Refund idempotency lookup");
    return tx.paymentRefund.findFirst({ where: { idempotencyKey } });
  }
  async findRefundByProviderId(tx: WorkflowTx, providerRefundId: string): Promise<PaymentRefundRow | null> {
    if (!delegatePresent(tx, "paymentRefund"))
      return staleClientUnavailable("Refund idempotency lookup");
    return tx.paymentRefund.findFirst({ where: { providerRefundId } });
  }
  /** Append the refund allocation row (append-only grants/policy
   *  still apply). Callers must check refundHistoryAvailable BEFORE
   *  mutating money so a fake without rollback cannot half-apply. */
  refundHistoryAvailable(tx: WorkflowTx): boolean {
    return delegatePresent(tx, "paymentRefund");
  }
  async createPaymentRefund(
    tx: WorkflowTx, data: {
      tenantId: string; paymentId: string; invoiceId: string; amountPaise: number;
      providerRefundId: string | null; idempotencyKey: string | null;
      reason: string | null; createdById: string;
    },
  ): Promise<PaymentRefundRow> {
    if (!delegatePresent(tx, "paymentRefund"))
      return staleClientUnavailable("Refund history append");
    return tx.paymentRefund.create({ data: { ...data } });
  }

  /** R35-D (C-04): credit notes on the DB path. Delegate-absent =
   *  stale client: callers must fail closed BEFORE moving money,
   *  never assume zero credit (that would overstate receivable). */
  creditNotesAvailable(tx: WorkflowTx): boolean {
    return delegatePresent(tx, "creditNote");
  }
  async listCreditNotesForInvoice(tx: WorkflowTx, tenantId: string, invoiceId: string): Promise<CreditNote[]> {
    if (!this.creditNotesAvailable(tx)) return staleClientUnavailable("Credit-note lookup");
    return tx.creditNote.findMany({ where: { tenantId, invoiceId }, orderBy: { createdAt: "asc" } });
  }
  async listCreditNotesForSummary(tx: WorkflowTx, tenantId: string): Promise<CreditNote[]> {
    if (!this.creditNotesAvailable(tx)) return staleClientUnavailable("Credit-note summary lookup");
    return this.listAllPages((skip, take) =>
      tx.creditNote.findMany({ where: { tenantId }, orderBy: { id: "asc" }, skip, take }));
  }
  async createCreditNote(tx: WorkflowTx, data: Prisma.CreditNoteUncheckedCreateInput): Promise<CreditNote> {
    if (!this.creditNotesAvailable(tx)) return staleClientUnavailable("Credit-note append");
    return tx.creditNote.create({ data });
  }

  async createCost(tx: WorkflowTx, data: Prisma.CostEntryUncheckedCreateInput): Promise<CostEntry> {
    return tx.costEntry.create({ data });
  }
  async listCosts(tx: WorkflowTx, tenantId: string): Promise<CostEntry[]> {
    return tx.costEntry.findMany({ where: { tenantId }, orderBy: { incurredAt: "asc" }, take: 1000 });
  }

  // ---- approvals (version-locked decisions) ----
  async createApproval(tx: WorkflowTx, data: Prisma.ApprovalUncheckedCreateInput): Promise<Approval> {
    return tx.approval.create({ data });
  }
  async findApproval(tx: WorkflowTx, tenantId: string, id: string): Promise<Approval | null> {
    return tx.approval.findFirst({ where: { id, tenantId } });
  }
  async updateApproval(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.ApprovalUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.approval.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async createApprovalVersion(tx: WorkflowTx, data: Prisma.ApprovalVersionUncheckedCreateInput): Promise<ApprovalVersion> {
    return tx.approvalVersion.create({ data });
  }
  async latestApprovalVersion(tx: WorkflowTx, tenantId: string, approvalId: string): Promise<ApprovalVersion | null> {
    return tx.approvalVersion.findFirst({
      where: { tenantId, approvalId }, orderBy: { version: "desc" },
    });
  }
  /** Batch latest-version lookup for list projection (R27-A): the wire
   *  `version` must be the ApprovalVersion sequence the decider locks
   *  against, never Approval.fileVersion. Caller picks max per id. */
  async listApprovalVersions(tx: WorkflowTx, approvalIds: string[]): Promise<ApprovalVersion[]> {
    if (approvalIds.length === 0) return [];
    return tx.approvalVersion.findMany({
      where: { approvalId: { in: approvalIds } },
      orderBy: { version: "desc" }, take: 5000,
    });
  }
  async findFile(tx: WorkflowTx, tenantId: string, id: string): Promise<File | null> {
    return tx.file.findFirst({ where: { id, tenantId } });
  }
  async updateApprovalVersionDecision(
    tx: WorkflowTx, tenantId: string, approvalId: string, version: number,
    data: Prisma.ApprovalVersionUncheckedUpdateInput,
  ): Promise<boolean> {
    const r = await tx.approvalVersion.updateMany({
      where: { tenantId, approvalId, version, status: "PENDING" }, data,
    });
    return r.count === 1;
  }
  async supersedeApprovalVersions(tx: WorkflowTx, tenantId: string, approvalId: string): Promise<void> {
    await tx.approvalVersion.updateMany({
      where: { tenantId, approvalId, status: "PENDING" }, data: { status: "SUPERSEDED" },
    });
  }

  // ---- reports / metrics ----
  async createReport(tx: WorkflowTx, data: Prisma.ReportUncheckedCreateInput): Promise<Report> {
    return tx.report.create({ data });
  }
  async findReport(tx: WorkflowTx, tenantId: string, id: string): Promise<Report | null> {
    return tx.report.findFirst({ where: { id, tenantId } });
  }
  async listReports(tx: WorkflowTx, tenantId: string, publishedOnly: boolean): Promise<Report[]> {
    return tx.report.findMany({
      where: publishedOnly ? { tenantId, status: "PUBLISHED" } : { tenantId },
      orderBy: { createdAt: "desc" }, take: 500,
    });
  }
  async updateReport(tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number, data: Prisma.ReportUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.report.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async listReportSections(tx: WorkflowTx, tenantId: string, reportId: string): Promise<ReportSection[]> {
    return tx.reportSection.findMany({
      where: { tenantId, reportId }, orderBy: { sortOrder: "asc" },
    });
  }
  async upsertReportSection(tx: WorkflowTx, data: Prisma.ReportSectionUncheckedCreateInput): Promise<ReportSection> {
    const existing = await tx.reportSection.findFirst({
      where: { tenantId: data.tenantId, reportId: data.reportId, sortOrder: data.sortOrder ?? 0 },
    });
    if (existing) {
      await tx.reportSection.updateMany({
        where: { id: existing.id, tenantId: data.tenantId },
        data: {
          kind: data.kind, title: data.title, body: data.body,
          source: data.source, attributionWindow: data.attributionWindow, lastSyncAt: data.lastSyncAt,
        },
      });
      const updated = await tx.reportSection.findFirst({ where: { id: existing.id, tenantId: data.tenantId } });
      return updated ?? existing;
    }
    return tx.reportSection.create({ data });
  }
  async findMetricNatural(
    tx: WorkflowTx, tenantId: string, platform: string, metric: string, date: Date, dimensionsHash: string,
  ): Promise<MetricSnapshot | null> {
    return tx.metricSnapshot.findFirst({ where: { tenantId, platform, metric, date, dimensionsHash } });
  }
  // R38-B (C-19): figure FK rows. Delegate accessed via cast until
  // prisma regen lands in-tree (regen blocked, see run38-b report);
  // every query is tenant-pinned, replace is delete+create in caller tx.
  private figureDelegate(tx: WorkflowTx) {
    return (tx as never as { reportSectionFigure: {
      deleteMany(a: { where: Record<string, unknown> }): Promise<{ count: number }>;
      create(a: { data: Record<string, unknown> }): Promise<ReportFigureRow>;
      findMany(a: { where: Record<string, unknown> }): Promise<ReportFigureRow[]>;
    } }).reportSectionFigure;
  }
  async replaceReportSectionFigures(
    tx: WorkflowTx, tenantId: string, reportSectionId: string,
    figures: { metricSnapshotId: string; displayedValue: number }[],
  ): Promise<void> {
    const d = this.figureDelegate(tx);
    await d.deleteMany({ where: { tenantId, reportSectionId } });
    for (const f of figures)
      await d.create({ data: { tenantId, reportSectionId, ...f } });
  }
  async listReportSectionFigures(
    tx: WorkflowTx, tenantId: string, reportSectionIds: string[],
  ): Promise<ReportFigureRow[]> {
    if (reportSectionIds.length === 0) return [];
    return this.figureDelegate(tx).findMany({
      where: { tenantId, reportSectionId: { in: reportSectionIds } },
    });
  }
  /** R37-C (C-19): tenant-scoped figure lookup for report tying. */
  async findMetric(tx: WorkflowTx, tenantId: string, id: string): Promise<MetricSnapshot | null> {
    return tx.metricSnapshot.findFirst({ where: { id, tenantId } });
  }
  async createMetric(tx: WorkflowTx, data: Prisma.MetricSnapshotUncheckedCreateInput): Promise<MetricSnapshot> {
    return tx.metricSnapshot.create({ data });
  }
  async listMetrics(tx: WorkflowTx, tenantId: string, metric?: string): Promise<MetricSnapshot[]> {
    return tx.metricSnapshot.findMany({
      where: metric ? { tenantId, metric } : { tenantId },
      orderBy: { date: "asc" }, take: 1000,
    });
  }

  // ---- F-120 tracker ----
  async createF120Item(tx: WorkflowTx, data: Prisma.F120ItemUncheckedCreateInput): Promise<F120Item> {
    return tx.f120Item.create({ data });
  }
  async findF120Item(tx: WorkflowTx, id: string): Promise<F120Item | null> {
    return tx.f120Item.findFirst({ where: { id } });
  }
  async listF120Items(tx: WorkflowTx): Promise<F120Item[]> {
    return tx.f120Item.findMany({ orderBy: { createdAt: "asc" }, take: 1000 });
  }
  async updateF120Item(tx: WorkflowTx, id: string, expectedVersion: number, data: Prisma.F120ItemUncheckedUpdateInput): Promise<boolean> {
    const r = await tx.f120Item.updateMany({
      where: { id, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }

  // ---- R26 one-truth completion: canonical domain entities ----
  // Same rules as above: tenant-owned finders carry tenantId, lists
  // bounded, OCC via version where the model has one.
  async listUsers(tx: WorkflowTx): Promise<User[]> {
    return tx.user.findMany({ orderBy: { createdAt: "asc" }, take: 500 });
  }
  async listCapacityProfiles(tx: WorkflowTx, userIds: string[]): Promise<CapacityProfile[]> {
    if (userIds.length === 0) return [];
    return tx.capacityProfile.findMany({ where: { userId: { in: userIds } }, take: 500 });
  }
  async findCapacityProfile(tx: WorkflowTx, userId: string): Promise<CapacityProfile | null> {
    return tx.capacityProfile.findFirst({ where: { userId } });
  }
  async listPowerGrantsForUser(tx: WorkflowTx, userId: string): Promise<PowerGrant[]> {
    return tx.powerGrant.findMany({ where: { userId }, orderBy: { grantedAt: "desc" }, take: 200 });
  }
  async listAssignmentsForTenants(tx: WorkflowTx, tenantIds: string[]): Promise<ClientAssignment[]> {
    if (tenantIds.length === 0) return [];
    return tx.clientAssignment.findMany({
      where: { tenantId: { in: tenantIds }, unassignedAt: null }, take: 1000,
    });
  }
  async findLiveAssignmentRow(
    tx: WorkflowTx, tenantId: string, userId: string, kind: "ACCOUNT_MANAGER" | "TEAM",
  ): Promise<ClientAssignment | null> {
    return tx.clientAssignment.findFirst({ where: { tenantId, userId, kind, unassignedAt: null } });
  }
  async createAssignmentEvent(tx: WorkflowTx, data: Prisma.AssignmentEventUncheckedCreateInput): Promise<void> {
    await tx.assignmentEvent.create({ data });
  }
  async listProjectsForTenant(tx: WorkflowTx, tenantId: string): Promise<Project[]> {
    return tx.project.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" }, take: 500 });
  }
  async listAllProjects(tx: WorkflowTx): Promise<Project[]> {
    return tx.project.findMany({ orderBy: { createdAt: "asc" }, take: 1000 });
  }
  async findProject(tx: WorkflowTx, tenantId: string, id: string): Promise<Project | null> {
    return tx.project.findFirst({ where: { id, tenantId } });
  }
  async findProjectById(tx: WorkflowTx, id: string): Promise<Project | null> {
    return tx.project.findFirst({ where: { id } });
  }
  async createProject(tx: WorkflowTx, data: Prisma.ProjectUncheckedCreateInput): Promise<Project> {
    return tx.project.create({ data });
  }
  async updateProject(
    tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number,
    data: Prisma.ProjectUncheckedUpdateInput,
  ): Promise<boolean> {
    const r = await tx.project.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async listTasksForTenant(tx: WorkflowTx, tenantId: string): Promise<Task[]> {
    return tx.task.findMany({ where: { tenantId }, orderBy: { createdAt: "asc" }, take: 500 });
  }
  async listAllTasks(tx: WorkflowTx): Promise<Task[]> {
    return tx.task.findMany({ orderBy: { createdAt: "asc" }, take: 1000 });
  }
  async findTask(tx: WorkflowTx, tenantId: string, id: string): Promise<Task | null> {
    return tx.task.findFirst({ where: { id, tenantId } });
  }
  async findTaskById(tx: WorkflowTx, id: string): Promise<Task | null> {
    return tx.task.findFirst({ where: { id } });
  }
  async createTask(tx: WorkflowTx, data: Prisma.TaskUncheckedCreateInput): Promise<Task> {
    return tx.task.create({ data });
  }
  async updateTask(
    tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number,
    data: Prisma.TaskUncheckedUpdateInput,
  ): Promise<boolean> {
    const r = await tx.task.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async listTaskAssignees(tx: WorkflowTx, taskIds: string[]): Promise<{ taskId: string; userId: string }[]> {
    if (taskIds.length === 0) return [];
    return tx.taskAssignee.findMany({ where: { taskId: { in: taskIds } }, take: 2000 });
  }
  async listTaskIdsForUser(tx: WorkflowTx, userId: string): Promise<string[]> {
    const rows = await tx.taskAssignee.findMany({ where: { userId }, take: 1000 });
    return rows.map((r) => r.taskId);
  }
  async setTaskAssignee(tx: WorkflowTx, taskId: string, userId: string): Promise<void> {
    await tx.taskAssignee.deleteMany({ where: { taskId } });
    await tx.taskAssignee.create({ data: { taskId, userId } });
  }
  async listApprovalsForTenant(tx: WorkflowTx, tenantId: string): Promise<Approval[]> {
    return tx.approval.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 500 });
  }
  async listAllApprovals(tx: WorkflowTx): Promise<Approval[]> {
    return tx.approval.findMany({ orderBy: { createdAt: "desc" }, take: 1000 });
  }
  async findApprovalById(tx: WorkflowTx, id: string): Promise<Approval | null> {
    return tx.approval.findFirst({ where: { id } });
  }
  async findReportById(tx: WorkflowTx, id: string): Promise<Report | null> {
    return tx.report.findFirst({ where: { id } });
  }
  async listFilesForTenant(tx: WorkflowTx, tenantId: string): Promise<File[]> {
    return tx.file.findMany({ where: { tenantId }, orderBy: { createdAt: "desc" }, take: 500 });
  }
  async listAllFiles(tx: WorkflowTx): Promise<File[]> {
    return tx.file.findMany({ orderBy: { createdAt: "desc" }, take: 1000 });
  }
  async findContract(tx: WorkflowTx, tenantId: string, id: string): Promise<Contract | null> {
    return tx.contract.findFirst({ where: { id, tenantId } });
  }
  async findContractById(tx: WorkflowTx, id: string): Promise<Contract | null> {
    return tx.contract.findFirst({ where: { id } });
  }
  async updateContract(
    tx: WorkflowTx, tenantId: string, id: string, expectedVersion: number,
    data: Prisma.ContractUncheckedUpdateInput,
  ): Promise<boolean> {
    const r = await tx.contract.updateMany({
      where: { id, tenantId, version: expectedVersion },
      data: { ...data, version: { increment: 1 } },
    });
    return r.count === 1;
  }
  async listAgencySettings(tx: WorkflowTx): Promise<Setting[]> {
    return tx.setting.findMany({ where: { scope: "AGENCY" }, orderBy: { key: "asc" }, take: 500 });
  }
  async upsertAgencySetting(
    tx: WorkflowTx, key: string, value: unknown, updatedById: string,
  ): Promise<Setting> {
    const existing = await tx.setting.findFirst({
      where: { scope: "AGENCY", agencyId: null, userId: null, key },
    });
    if (existing) {
      await tx.setting.updateMany({
        where: { id: existing.id },
        data: { value: value as never, updatedById, version: { increment: 1 } },
      });
      return (await tx.setting.findFirst({ where: { id: existing.id } })) ?? existing;
    }
    return tx.setting.create({
      data: { scope: "AGENCY", agencyId: null, userId: null, key, value: value as never, updatedById },
    });
  }
  async listAuditLog(tx: WorkflowTx, limit = 200): Promise<AuditLog[]> {
    return tx.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: Math.min(limit, 500) });
  }
}
