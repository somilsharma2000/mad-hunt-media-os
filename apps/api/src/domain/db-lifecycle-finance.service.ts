// Run17 Track D — DB-backed lifecycle + finance workflows.
//
// Same business law as the in-memory LifecycleStore / FinanceStore
// (unit-tested, Run16), now persisted through WorkflowRepository inside
// tenant-scoped transactions, with AuditLog + OutboxEvent written in the
// SAME transaction as each mutation. Run18 (F-362) closed the Run17
// schema gaps: invoice numbers are allocated from the InvoiceSequence
// counter row inside the creation tx (caller-supplied numbers are
// REJECTED, Run19 — never silently ignored), and partial refunds persist via
// Payment.refundedPaise + append-only PaymentRefund rows. Onboarding
// ACTIVE gate still derives from real rows instead of checklist flags.
import type {
  ClientStatus, InvoiceStatus, LeadStage, Niche, PaymentStatus,
  ProposalStatus, RetainerStatus,
} from "@agency-os/shared";
import { CLIENT_TRANSITIONS, PROPOSAL_TRANSITIONS } from "@agency-os/shared";
import type { CreditNote, Invoice, Lead, Payment, Proposal, Retainer, Tenant } from "@agency-os/db";
import { advanceBillingDate, type BillingCycle } from "../finance/operable-finance";
import { assertPaise, computeGst } from "../finance/gst";
import { conflict, forbidden, notFoundOpaque, validation } from "./errors";
import {
  optDate, req, reqDate, requireMoneyVisible, requireSA, requireTenantVisible,
  type WorkflowActor,
} from "./db-workflow-common";
import { WorkflowRepository, type WorkflowTx } from "./db-workflow-repository";
import { rejectChurnPayload, requireChurnRecord } from "./churn-taxonomy";
import { decideAuthz } from "./authz";
import { validateRetainerTerms } from "../finance/retainer-economics";
import {
  applyClientOffboardingSweep, assertClientNotFrozen, assertOffboardingActor,
  clientDataExportSlot, isOffboardingTarget, sweepRevocationTotal,
} from "./client-offboarding";

const LEAD_FLOW: Record<LeadStage, readonly LeadStage[]> = {
  LEAD: ["DISCOVERY", "LOST"], DISCOVERY: ["PROPOSAL", "LOST"],
  PROPOSAL: ["SIGNED_CONTRACT", "LOST"], SIGNED_CONTRACT: ["ONBOARDING"],
  ONBOARDING: ["KICKOFF"], KICKOFF: ["MONTHLY_WORK"], MONTHLY_WORK: ["REPORT"],
  REPORT: ["RENEW"], RENEW: ["MONTHLY_WORK"], LOST: [],
};
const RETAINER_FLOW: Record<RetainerStatus, readonly RetainerStatus[]> = {
  DRAFT: ["ACTIVE", "ENDED"], ACTIVE: ["PAUSED", "ENDED"], PAUSED: ["ACTIVE", "ENDED"], ENDED: [],
};
const NICHES: readonly string[] = [
  "RESTAURANT_CAFE", "GYM_FITNESS", "REAL_ESTATE", "ECOMMERCE",
  "CLINIC_HEALTHCARE", "COACHING_EDUCATION", "LOCAL_SERVICE", "OTHER",
];
const paise = (v: number, field: string): number => {
  try { return assertPaise(v, field); } catch (e) { throw validation((e as Error).message, "MONEY"); }
};
const stale = (): never => { throw conflict("Stale version: row changed concurrently, reload and retry", "STALE_VERSION"); };

/** Payment row as read back; refundedPaise is absent on rows created by
 *  a stale generated client / old fake, hence optional (treated as 0,
 *  except legacy PARTIALLY_REFUNDED which is refused, never guessed). */
export type PaymentRow = Payment & { refundedPaise?: number };

/** Indian financial year (Apr-Mar) label for an instant, e.g. Dec 2026
 *  and Feb 2027 are both "2026-27". Computed in Asia/Kolkata (Run19):
 *  the agency/GST series boundary is Apr 1 00:00 IST, so an invoice
 *  created 2027-03-31T19:00Z (Apr 1 00:30 IST) belongs to FY 2027-28 —
 *  UTC date parts put the first 5.5h of Apr 1 IST in the prior FY. */
const IST_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", year: "numeric", month: "numeric",
});
export function financialYearOf(date: Date): string {
  let year = NaN, month = NaN;
  for (const part of IST_PARTS.formatToParts(date)) {
    if (part.type === "year") year = Number(part.value);
    if (part.type === "month") month = Number(part.value);
  }
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}
/** INV/26-27/0001 — 14 chars, inside the 16-char GST serial limit with
 *  room to grow to 6 sequence digits within a financial year. */
export function formatInvoiceNumber(financialYear: string, value: number): string {
  const short = `${financialYear.slice(2, 4)}-${financialYear.slice(5, 7)}`;
  return `INV/${short}/${String(value).padStart(4, "0")}`;
}

/** CN/26-27/0001 — credit-note serial, same FY law as invoices,
 *  allocated from InvoiceSequence series "CN" inside the resolve tx. */
export function formatCreditNoteNumber(financialYear: string, value: number): string {
  const short = `${financialYear.slice(2, 4)}-${financialYear.slice(5, 7)}`;
  return `CN/${short}/${String(value).padStart(4, "0")}`;
}

export interface SignatureProof { provider: string; providerRef: string; verifiedAt: string }

export class DbLifecycleFinanceService {
  constructor(
    private readonly repo: WorkflowRepository = new WorkflowRepository(),
    private readonly now: () => Date = () => new Date(),
  ) {}

  // ---------- lifecycle ----------
  private requireLeadStaff(actor: WorkflowActor): void {
    if (!["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER"].includes(actor.role))
      throw forbidden("Lead pipeline is staff-only");
  }
  /** R40-A E3: lead estimated value is money — SA-only projection
   *  on every surface (canonical projectLead already strips it;
   *  raw workflow rows must not leak it to Admin/AM). Contact PII
   *  stays: AM is owner-scoped to own pipeline below. */
  private redactLeadMoney(actor: WorkflowActor, lead: Lead): Lead {
    return actor.role === "SUPER_ADMIN" ? lead
      : { ...lead, estimatedValuePaise: null };
  }
  private assertLeadVisible(actor: WorkflowActor, lead: Lead | null): Lead {
    // AM sees only own pipeline; opaque 404, no existence leak.
    if (!lead || (actor.role === "ACCOUNT_MANAGER" && lead.ownerId !== actor.id)) throw notFoundOpaque();
    return lead;
  }

  async createLead(actor: WorkflowActor, dto: {
    contactName: string; source: string; niche: string; ownerId?: string; nextFollowUpAt?: string;
  }): Promise<Lead> {
    this.requireLeadStaff(actor);
    if (!NICHES.includes(dto.niche)) throw validation(`niche must be one of ${NICHES.join(", ")}`, "NICHE");
    return this.repo.runner.scoped(null, async (tx) => {
      const lead = await this.repo.createLead(tx, {
        contactName: req(dto.contactName, "contactName"), source: req(dto.source, "source"),
        niche: dto.niche as Niche, stage: "LEAD",
        ownerId: actor.role === "ACCOUNT_MANAGER" ? actor.id : dto.ownerId ?? null,
        nextFollowUpAt: optDate(dto.nextFollowUpAt, "nextFollowUpAt") ?? null,
      });
      await this.repo.appendAudit(tx, actor, "lead.create", { targetType: "Lead", targetId: lead.id });
      return this.redactLeadMoney(actor, lead);
    });
  }

  async listLeads(actor: WorkflowActor): Promise<Lead[]> {
    this.requireLeadStaff(actor);
    // R40-A E3: AM owner-scoped (own pipeline only); money redacted.
    const rows = await this.repo.runner.scoped(null, (tx) =>
      this.repo.listLeads(tx, actor.role === "ACCOUNT_MANAGER" ? actor.id : undefined));
    return rows.map((l) => this.redactLeadMoney(actor, l));
  }

  async moveLead(actor: WorkflowActor, id: string, to: LeadStage, opts: {
    lostReason?: string; expectedVersion?: number;
  } = {}): Promise<Lead> {
    this.requireLeadStaff(actor);
    return this.repo.runner.scoped(null, async (tx) => {
      const lead = this.assertLeadVisible(actor, await this.repo.findLead(tx, id));
      if (opts.expectedVersion !== undefined && opts.expectedVersion !== lead.version) stale();
      if (!LEAD_FLOW[lead.stage].includes(to))
        throw conflict(`Lead cannot move ${lead.stage} -> ${to} (no stage skipping)`, "INVALID_TRANSITION");
      if (to === "LOST") req(opts.lostReason, "lostReason");
      if (to === "SIGNED_CONTRACT" && !(await this.repo.findAcceptedProposal(tx, id)))
        throw conflict("SIGNED_CONTRACT requires an ACCEPTED proposal first", "GATE_PROPOSAL");
      const ok = await this.repo.updateLead(tx, id, lead.version, {
        stage: to, ...(to === "LOST" ? { lostReason: opts.lostReason!.trim() } : {}),
      });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, `lead.stage.${to}`, {
        tenantId: lead.tenantId, targetType: "Lead", targetId: id, detail: { from: lead.stage, to },
      });
      return this.redactLeadMoney(actor, (await this.repo.findLead(tx, id))!);
    });
  }

  async createProposal(actor: WorkflowActor, leadId: string, dto: {
    title: string; amountPaise?: number; validUntil?: string;
  }): Promise<Proposal> {
    this.requireLeadStaff(actor);
    if (dto.amountPaise !== undefined) paise(dto.amountPaise, "amountPaise");
    return this.repo.runner.scoped(null, async (tx) => {
      const lead = this.assertLeadVisible(actor, await this.repo.findLead(tx, leadId));
      if (lead.stage === "LOST" || lead.tenantId)
        throw conflict(`Cannot propose for a ${lead.stage} lead`, "INVALID_TRANSITION");
      const proposal = await this.repo.createProposal(tx, {
        leadId, title: req(dto.title, "title"), status: "DRAFT",
        amountPaise: dto.amountPaise ?? null,
        validUntil: optDate(dto.validUntil, "validUntil") ?? null,
      });
      await this.repo.appendAudit(tx, actor, "proposal.create", { targetType: "Proposal", targetId: proposal.id });
      return proposal;
    });
  }

  async transitionProposal(actor: WorkflowActor, id: string, to: ProposalStatus): Promise<Proposal> {
    this.requireLeadStaff(actor);
    return this.repo.runner.scoped(null, async (tx) => {
      const proposal = await this.repo.findProposal(tx, id);
      if (!proposal?.leadId) throw notFoundOpaque();
      this.assertLeadVisible(actor, await this.repo.findLead(tx, proposal.leadId));
      if (!PROPOSAL_TRANSITIONS[proposal.status].includes(to))
        throw conflict(`Proposal cannot move ${proposal.status} -> ${to}`, "INVALID_TRANSITION");
      if (to === "ACCEPTED" && proposal.validUntil && this.now().getTime() > proposal.validUntil.getTime())
        throw conflict("Proposal validity has expired; re-issue instead of accepting", "PROPOSAL_EXPIRED");
      const decided = ["ACCEPTED", "REJECTED", "EXPIRED", "WITHDRAWN"].includes(to);
      const ok = await this.repo.updateProposal(tx, id, proposal.version, {
        status: to, ...(decided ? { decidedAt: this.now() } : {}),
        ...(to === "SENT" ? { sentAt: this.now() } : {}),
      });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, `proposal.${to.toLowerCase()}`, { targetType: "Proposal", targetId: id });
      return (await this.repo.findProposal(tx, id))!;
    });
  }

  /** Convert exactly once, atomically: Tenant(ONBOARDING) + AM assignment
   *  + Lead.tenantId/stage + audit + outbox in one tx. Replay returns the
   *  same tenant. SIGNED is provider proof, never a staff click. */
  async convertLeadToClient(actor: WorkflowActor, leadId: string, dto: {
    clientName: string; legalName?: string; accountManagerId: string; signatureProof: SignatureProof;
  }): Promise<Tenant> {
    // Service/RLS alignment (F-367, Run19): conversion inserts Tenant +
    // ClientAssignment and attaches the lead across tenants; RLS admits
    // that only for SA/Admin (deliberate cross-tenant-attach guard),
    // while the service used to allow AM and die 42501 mid-tx. Refuse
    // AM here with a clear error until an RLS-fit decision widens the
    // DB policies. AM create/list/move/proposal pipeline is unaffected.
    if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN")
      throw forbidden("Lead conversion is Super Admin / Admin (DB policy admits no wider role)", "CONVERT_ROLE");
    const proof = dto.signatureProof;
    if (!proof?.provider?.trim() || !proof.providerRef?.trim() || Number.isNaN(Date.parse(proof.verifiedAt ?? "")))
      throw validation("Signed agreement needs provider signature proof (provider, providerRef, verifiedAt); a staff click is not a signature", "GATE_SIGNATURE");
    req(dto.accountManagerId, "accountManagerId");
    return this.repo.runner.scoped(null, async (tx) => {
      const lead = this.assertLeadVisible(actor, await this.repo.findLead(tx, leadId));
      if (lead.tenantId) {
        const existing = await this.repo.findTenant(tx, lead.tenantId);
        if (existing) return existing; // idempotent replay, never a second tenant
      }
      if (lead.stage !== "SIGNED_CONTRACT")
        throw conflict(`Conversion requires SIGNED_CONTRACT, lead is ${lead.stage}`, "GATE_STAGE");
      if (!(await this.repo.findAcceptedProposal(tx, leadId)))
        throw conflict("Conversion requires an ACCEPTED proposal", "GATE_PROPOSAL");
      // Same AM law as assignAccountManager: conversion must not file a
      // pending/inactive/wrong-role user as kind=ACCOUNT_MANAGER and
      // thereby satisfy the ACTIVE gate with a non-AM.
      const am = await this.repo.findUserById(tx, dto.accountManagerId);
      if (!am || am.role !== "ACCOUNT_MANAGER" || !am.isActive || am.keycloakId.startsWith("pending:"))
        throw validation("Account manager must be an active, identity-linked ACCOUNT_MANAGER member", "AM_ASSIGNEE");
      const tenant = await this.repo.createTenant(tx, {
        brandName: req(dto.clientName, "clientName"),
        legalName: dto.legalName?.trim() || dto.clientName.trim(),
        status: "ONBOARDING", relationshipKind: "CONFIRMED_CLIENT", evidenceKind: "NONE",
      });
      await this.repo.createAssignment(tx, {
        userId: dto.accountManagerId, tenantId: tenant.id, assignedById: actor.id,
        reason: "Assigned at lead conversion", kind: "ACCOUNT_MANAGER", unassignedAt: null,
      });
      // Lead contact becomes the primary client contact (gate fact),
      // instead of conversion creating a tenant with zero contacts.
      await this.repo.createClientContact(tx, {
        tenantId: tenant.id, name: lead.contactName,
        email: lead.contactEmail ?? null, phone: lead.contactPhone ?? null,
        contactType: "OWNER", isPrimary: true, isActive: true,
      });
      const ok = await this.repo.updateLead(tx, leadId, lead.version, { tenantId: tenant.id, stage: "ONBOARDING" });
      if (!ok) stale();
      await this.repo.appendAudit(tx, actor, "lead.convert", {
        tenantId: tenant.id, targetType: "Tenant", targetId: tenant.id,
        detail: { leadId, signatureProvider: proof.provider, signatureRef: proof.providerRef },
      });
      await this.enqueueOutbox(tx, tenant.id, "Tenant", tenant.id, "CLIENT_ONBOARDING_STARTED",
        `tenant:${tenant.id}:onboarding-started`, { accountManagerId: dto.accountManagerId });
      return tenant;
    });
  }

  async getClient(actor: WorkflowActor, tenantId: string): Promise<Tenant> {
    requireTenantVisible(actor, tenantId);
    // R40-A E2: client record assigned-only; break-glass work
    // scope does not open the record (opaque denial).
    if (!decideAuthz(actor, "client:read", tenantId).allow) throw notFoundOpaque();
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, tenantId);
      if (!tenant) throw notFoundOpaque();
      return tenant;
    });
  }


  /** Single gate derivation (D-05): transitionClient and the checklist
   *  endpoint read the SAME facts -> same missing list, never divergent. */
  private onboardingMissing(f: {
    contacts: number; businessUnits: number; taxProfiles: number;
    signedContracts: number; accountManagers: number;
  }): string[] {
    return [
      ...(f.contacts === 0 ? ["contacts"] : []),
      ...(f.businessUnits === 0 ? ["services/businessUnit"] : []),
      ...(f.taxProfiles === 0 ? ["taxProfile"] : []),
      ...(f.signedContracts === 0 ? ["signedContract"] : []),
      ...(f.accountManagers === 0 ? ["accountManager"] : []),
    ];
  }

  /** Onboarding gate checklist (D-05): what the ACTIVE gate still needs,
   *  derived from real rows. SA/Admin/assigned-AM read; tax presence is a
   *  boolean fact for Admin (no GSTIN exposure — see onboardingFacts). */
  async getOnboardingChecklist(actor: WorkflowActor, tenantId: string) {
    this.requireOnboardingStaff(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, tenantId);
      if (!tenant) throw notFoundOpaque();
      const f = await this.repo.onboardingFacts(tx, tenantId);
      const missing = this.onboardingMissing(f);
      const item = (key: string, count: number) => ({ key, satisfied: count > 0, count });
      return {
        tenantId, status: tenant.status,
        readyForActive: missing.length === 0,
        missing,
        items: [
          item("contacts", f.contacts),
          item("services/businessUnit", f.businessUnits),
          item("taxProfile", f.taxProfiles),
          item("signedContract", f.signedContracts),
          item("accountManager", f.accountManagers),
        ],
      };
    });
  }

  private requireOnboardingStaff(actor: WorkflowActor, tenantId: string): void {
    requireTenantVisible(actor, tenantId);
    const ok = actor.role === "SUPER_ADMIN" || actor.role === "ADMIN" ||
      (actor.role === "ACCOUNT_MANAGER" && (actor.assignedTenantIds ?? []).includes(tenantId)); // R38 F-E1 break-glass != PII
    if (!ok) throw notFoundOpaque();
  }

  /** R30-C freeze: no new setup/work rows for an offboarding or
   *  archived client. Reads and money collection stay untouched. */
  private async requireTenantNotFrozen(
    tx: WorkflowTx, tenantId: string, what: string,
  ): Promise<void> {
    const tenant = await this.repo.findTenant(tx, tenantId);
    if (!tenant) throw notFoundOpaque();
    assertClientNotFrozen(tenant.status, what);
  }

  // ---- onboarding prerequisite CRUD subset (D-05) ----
  // Contacts / business units / contracts: SA/Admin/assigned-AM.
  // Tax profile: SA only (GSTIN/money law — Admin zero money).
  // Contract SIGNED only with provider signature proof (same rule as
  // conversion); without proof it is DRAFT and does not satisfy the gate.

  async createClientContact(actor: WorkflowActor, tenantId: string, dto: {
    name: string; email?: string; phone?: string;
    contactType?: string; isPrimary?: boolean;
  }) {
    this.requireOnboardingStaff(actor, tenantId);
    const types = ["OWNER", "APPROVER", "BILLING", "STAFF", "VIEWER"];
    if (dto.contactType && !types.includes(dto.contactType))
      throw validation(`contactType must be one of ${types.join(", ")}`, "CONTACT_TYPE");
    if (dto.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(dto.email))
      throw validation("contact email is invalid", "EMAIL");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      await this.requireTenantNotFrozen(tx, tenantId, "client contact");
      const row = await this.repo.createClientContact(tx, {
        tenantId, name: req(dto.name, "name"),
        email: dto.email?.trim() || null, phone: dto.phone?.trim() || null,
        contactType: (dto.contactType ?? "STAFF") as never,
        isPrimary: dto.isPrimary ?? false, isActive: true,
      });
      await this.repo.appendAudit(tx, actor, "client.contact.create", { tenantId, targetType: "ClientContact", targetId: row.id });
      return row;
    });
  }

  async listClientContacts(actor: WorkflowActor, tenantId: string) {
    this.requireOnboardingStaff(actor, tenantId);
    return this.repo.runner.scoped(tenantId, (tx) => this.repo.listClientContacts(tx, tenantId));
  }

  /** Deactivate a client contact (CRUD update leg): gate stops counting
   *  it immediately; row/history retained, never deleted. */
  async deactivateClientContact(actor: WorkflowActor, tenantId: string, contactId: string) {
    this.requireOnboardingStaff(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const ok = await this.repo.deactivateClientContact(tx, tenantId, contactId);
      if (!ok) throw notFoundOpaque();
      await this.repo.appendAudit(tx, actor, "client.contact.deactivate", { tenantId, targetType: "ClientContact", targetId: contactId });
      return { tenantId, contactId, isActive: false };
    });
  }

  async createBusinessUnit(actor: WorkflowActor, tenantId: string, dto: {
    name: string; niche: string; headlineKpi: string; subType?: string;
  }) {
    this.requireOnboardingStaff(actor, tenantId);
    if (!NICHES.includes(dto.niche)) throw validation(`niche must be one of ${NICHES.join(", ")}`, "NICHE");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      await this.requireTenantNotFrozen(tx, tenantId, "business unit");
      const row = await this.repo.createBusinessUnit(tx, {
        tenantId, name: req(dto.name, "name"), niche: dto.niche as Niche,
        headlineKpi: req(dto.headlineKpi, "headlineKpi"),
        subType: dto.subType?.trim() || null,
      });
      await this.repo.appendAudit(tx, actor, "client.businessUnit.create", { tenantId, targetType: "BusinessUnit", targetId: row.id });
      return row;
    });
  }

  async listBusinessUnits(actor: WorkflowActor, tenantId: string) {
    this.requireOnboardingStaff(actor, tenantId);
    return this.repo.runner.scoped(tenantId, (tx) => this.repo.listBusinessUnits(tx, tenantId));
  }

  async createTaxProfile(actor: WorkflowActor, tenantId: string, dto: {
    legalName?: string; gstin?: string; placeOfSupply?: string;
    sacCode?: string; gstRateBps?: number; isDefault?: boolean;
  }) {
    requireSA(actor, "Tax profile writes");
    requireTenantVisible(actor, tenantId);
    if (!dto.gstin?.trim() && !dto.legalName?.trim())
      throw validation("Tax profile needs a GSTIN or legal name", "TAX_PROFILE");
    if (dto.gstRateBps !== undefined && (!Number.isInteger(dto.gstRateBps) || dto.gstRateBps < 0 || dto.gstRateBps > 10000))
      throw validation("gstRateBps must be an integer 0..10000", "TAX_RATE");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      await this.requireTenantNotFrozen(tx, tenantId, "tax profile");
      const row = await this.repo.createTaxProfile(tx, {
        ownerType: "CLIENT", tenantId,
        legalName: dto.legalName?.trim() || null,
        gstin: dto.gstin?.trim().toUpperCase() || null,
        placeOfSupply: dto.placeOfSupply?.trim() || null,
        sacCode: dto.sacCode?.trim() || null,
        gstRateBps: dto.gstRateBps ?? 1800,
        isDefault: dto.isDefault ?? false,
      });
      await this.repo.appendAudit(tx, actor, "client.taxProfile.create", { tenantId, targetType: "TaxProfile", targetId: row.id });
      return row;
    });
  }

  async listTaxProfiles(actor: WorkflowActor, tenantId: string) {
    requireSA(actor, "Tax profile reads");
    requireTenantVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, (tx) => this.repo.listTaxProfiles(tx, tenantId));
  }

  async createContract(actor: WorkflowActor, tenantId: string, dto: {
    startDate: string; endDate: string; documentUrl?: string;
    signatureProof?: SignatureProof;
  }) {
    this.requireOnboardingStaff(actor, tenantId);
    const start = reqDate(dto.startDate, "startDate");
    const end = reqDate(dto.endDate, "endDate");
    if (end <= start) throw validation("Contract endDate must be after startDate", "CONTRACT_DATES");
    const proof = dto.signatureProof;
    if (proof && (!proof.provider?.trim() || !proof.providerRef?.trim() || Number.isNaN(Date.parse(proof.verifiedAt ?? ""))))
      throw validation("Signed contract needs provider signature proof (provider, providerRef, verifiedAt)", "GATE_SIGNATURE");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      await this.requireTenantNotFrozen(tx, tenantId, "contract");
      const row = await this.repo.createContract(tx, {
        tenantId, startDate: start, endDate: end,
        documentUrl: dto.documentUrl?.trim() || null,
        status: proof ? "SIGNED" : "DRAFT", signed: Boolean(proof),
      });
      await this.repo.appendAudit(tx, actor, "client.contract.create", {
        tenantId, targetType: "Contract", targetId: row.id,
        detail: { status: row.status, ...(proof ? { signatureProvider: proof.provider, signatureRef: proof.providerRef } : {}) },
      });
      return row;
    });
  }

  async listContracts(actor: WorkflowActor, tenantId: string) {
    this.requireOnboardingStaff(actor, tenantId);
    return this.repo.runner.scoped(tenantId, (tx) => this.repo.listContracts(tx, tenantId));
  }

  /** Assign the account manager the ACTIVE gate counts — kind is set
   *  explicitly to ACCOUNT_MANAGER (never the TEAM default). Target must
   *  be an active, identity-linked ACCOUNT_MANAGER user. Idempotent for
   *  an already-live assignment of the same user. */
  async assignAccountManager(actor: WorkflowActor, tenantId: string, dto: {
    userId: string; reason: string;
  }) {
    if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN")
      throw forbidden("Account manager assignment is Super Admin / Admin");
    requireTenantVisible(actor, tenantId);
    req(dto.userId, "userId"); req(dto.reason, "reason");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      await this.requireTenantNotFrozen(tx, tenantId, "account manager assignment");
      const user = await this.repo.findUserById(tx, dto.userId);
      if (!user || user.role !== "ACCOUNT_MANAGER" || !user.isActive || user.keycloakId.startsWith("pending:"))
        throw validation("Account manager must be an active, identity-linked ACCOUNT_MANAGER member", "AM_ASSIGNEE");
      if (await this.repo.findLiveAssignment(tx, tenantId, dto.userId, "ACCOUNT_MANAGER"))
        return { tenantId, userId: dto.userId, kind: "ACCOUNT_MANAGER" as const, alreadyAssigned: true };
      await this.repo.createAssignment(tx, {
        userId: dto.userId, tenantId, assignedById: actor.id,
        reason: dto.reason.trim(), kind: "ACCOUNT_MANAGER", unassignedAt: null,
      });
      await this.repo.appendAudit(tx, actor, "client.accountManager.assign", {
        tenantId, targetType: "Tenant", targetId: tenantId, detail: { userId: dto.userId },
      });
      return { tenantId, userId: dto.userId, kind: "ACCOUNT_MANAGER" as const, alreadyAssigned: false };
    });
  }

  /** Client lifecycle transition. ACTIVE gate reads real onboarding rows
   *  (contacts, business unit/services, tax profile, signed contract, AM
   *  assignment) — setup data must exist, flags cannot fake it.
   *  R30-C: OFFBOARDING/ARCHIVED/CHURNED run the revocation sweep
   *  (client-offboarding.ts) in this same tx and are Super Admin only
   *  (RLS SA-only tables; Admin keeps non-terminal transitions).
   *  Replaying an offboarding target is idempotent: the sweep re-runs
   *  (catching late grants), no version bump, audit only if the
   *  replay actually revoked something. */
  async transitionClient(actor: WorkflowActor, tenantId: string, to: ClientStatus, expectedVersion?: number, opts: { churnReason?: string; churnNote?: string } = {}): Promise<Tenant> {
    if (actor.role !== "SUPER_ADMIN" && actor.role !== "ADMIN")
      throw forbidden("Client lifecycle changes are Super Admin / Admin");
    assertOffboardingActor(actor.role, to);
    requireTenantVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, tenantId);
      if (!tenant) throw notFoundOpaque();
      if (expectedVersion !== undefined && expectedVersion !== tenant.version) stale();
      if (tenant.status === to && isOffboardingTarget(to)) {
        const sweep = await applyClientOffboardingSweep(tx, {
          tenantId, to, actorId: actor.id, now: this.now(),
        });
        if (sweepRevocationTotal(sweep) > 0)
          await this.repo.appendAudit(tx, actor, "client.offboarding_sweep", {
            tenantId, targetType: "Tenant", targetId: tenantId,
            detail: { to, replay: true, sweep: { ...sweep } },
          });
        return tenant;
      }
      if (!CLIENT_TRANSITIONS[tenant.status].includes(to))
        throw conflict(`Client cannot move ${tenant.status} -> ${to}`, "INVALID_TRANSITION");
      // C-11: churn taxonomy gate (replay above is exempt — the record
      // was required on the first CHURNED transition).
      const churn = to === "CHURNED" ? requireChurnRecord(opts) : (rejectChurnPayload(opts), null);
      if (to === "ACTIVE") {
        const missing = this.onboardingMissing(await this.repo.onboardingFacts(tx, tenantId));
        if (missing.length) throw conflict(`Onboarding incomplete, missing: ${missing.join(", ")}`, "GATE_ONBOARDING");
      }
      const terminal = to === "ARCHIVED" || to === "CHURNED";
      const ok = await this.repo.updateTenantStatus(
        tx, tenantId, tenant.version, to, terminal ? this.now() : undefined,
        churn ?? undefined);
      if (!ok) stale();
      const sweep = isOffboardingTarget(to)
        ? await applyClientOffboardingSweep(tx, {
          tenantId, to, actorId: actor.id, now: this.now(),
        })
        : null;
      await this.repo.appendAudit(tx, actor, `client.${to.toLowerCase()}`, {
        tenantId, targetType: "Tenant", targetId: tenantId,
        detail: {
          from: tenant.status, to, ...(churn ?? {}),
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
      await this.enqueueOutbox(tx, tenantId, "Tenant", tenantId, "CLIENT_STATUS_CHANGED",
        `tenant:${tenantId}:status:${to}:v${tenant.version + 1}`,
        { from: tenant.status, to, ...(churn ?? {}), ...(sweep ? { sweep: { ...sweep } } : {}) });
      return (await this.repo.findTenant(tx, tenantId))!;
    });
  }

  /** R30-C honest export slot (SA only — export would carry money/PII).
   *  No pipeline is connected; this never fabricates a file or URL. */
  async getClientDataExportSlot(actor: WorkflowActor, tenantId: string) {
    requireSA(actor, "Client data export");
    requireTenantVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const tenant = await this.repo.findTenant(tx, tenantId);
      if (!tenant) throw notFoundOpaque();
      const [invoices, reports, auditEntries] = await Promise.all([
        tx.invoice.count({ where: { tenantId } }),
        tx.report.count({ where: { tenantId } }),
        tx.auditLog.count({ where: { tenantId } }),
      ]);
      return clientDataExportSlot(tenantId, tenant.status,
        { invoices, reports, auditEntries });
    });
  }

  private async enqueueOutbox(
    tx: WorkflowTx, tenantId: string | null, aggregateType: string, aggregateId: string,
    eventType: string, dedupeKey: string, payload: Record<string, unknown>,
  ): Promise<void> {
    // Blind-dedupe safe (F-370): non-SA pre-check cannot see the row;
    // a dedupeKey conflict is treated as already-enqueued, not a 500.
    await this.repo.enqueueOutboxDeduped(tx, {
      tenantId, aggregateType, aggregateId, eventType, dedupeKey,
      payload: payload as never, status: "PENDING", availableAt: this.now(),
    });
  }

  // ---------- finance ----------
  async createRetainer(actor: WorkflowActor, tenantId: string, dto: {
    amountPaise: number; billingCycle: BillingCycle; startDate: string; endDate?: string; contractId?: string;
    contractedHoursPerCycle?: number;
    rollover?: { carryUnused: boolean; capPaise?: number; expiresAfterCycles?: number };
  }): Promise<Retainer> {
    requireSA(actor, "Money writes");
    if (paise(dto.amountPaise, "amountPaise") === 0) throw validation("Retainer amount must be > 0 paise", "MONEY");
    // C-10 terms law; persisted in Retainer columns (R38-B) + audit.
    let terms;
    try {
      terms = validateRetainerTerms({ amountPaise: dto.amountPaise, billingCycle: dto.billingCycle,
        contractedHoursPerCycle: dto.contractedHoursPerCycle, rollover: dto.rollover });
    } catch (e) { throw validation((e as Error).message, "RETAINER_TERMS"); }
    return this.repo.runner.scoped(tenantId, async (tx) => {
      await this.requireTenantNotFrozen(tx, tenantId, "retainer");
      const retainer = await this.repo.createRetainer(tx, {
        tenantId, amountPaise: dto.amountPaise, currency: "INR", billingCycle: dto.billingCycle,
        status: "DRAFT", startDate: reqDate(dto.startDate, "startDate"),
        endDate: optDate(dto.endDate, "endDate") ?? null,
        nextInvoiceAt: reqDate(dto.startDate, "startDate"), contractId: dto.contractId ?? null,
        contractedHoursPerCycle: terms.contractedHoursPerCycle,
        rolloverCarryUnused: terms.rollover?.carryUnused ?? null,
        rolloverCapPaise: terms.rollover?.capPaise ?? null,
        rolloverExpiresAfterCycles: terms.rollover?.expiresAfterCycles ?? null,
      } as never);
      await this.repo.appendAudit(tx, actor, "retainer.create", { tenantId, targetType: "Retainer", targetId: retainer.id, detail: { terms: { ...terms, rollover: terms.rollover ? { ...terms.rollover } : null } } });
      return retainer;
    });
  }

  async transitionRetainer(actor: WorkflowActor, tenantId: string, id: string, to: RetainerStatus): Promise<Retainer> {
    requireSA(actor, "Money writes");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const r = await this.repo.findRetainer(tx, tenantId, id);
      if (!r) throw notFoundOpaque();
      if (!RETAINER_FLOW[r.status].includes(to))
        throw conflict(`Retainer cannot move ${r.status} -> ${to}`, "INVALID_TRANSITION");
      if (!(await this.repo.updateRetainer(tx, tenantId, id, r.version, { status: to }))) stale();
      await this.repo.appendAudit(tx, actor, `retainer.${to.toLowerCase()}`, { tenantId, targetType: "Retainer", targetId: id });
      return (await this.repo.findRetainer(tx, tenantId, id))!;
    });
  }

  async getRetainer(actor: WorkflowActor, tenantId: string, id: string): Promise<Retainer> {
    requireMoneyVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const r = await this.repo.findRetainer(tx, tenantId, id);
      if (!r) throw notFoundOpaque();
      return r;
    });
  }

  // R27-G RETIRED from HTTP: caller-`interState` invoice create/
  // retainer-generate/issue/read routes now run on DbInvoiceService
  // (derived place-of-supply + frozen GST snapshot, C-01); DTOs reject
  // interState/number as unknown fields. These methods remain only
  // for run17/run18 service-level regression suites — do NOT re-wire
  // them to a controller.
  private async buildInvoice(
    tx: WorkflowTx, actor: WorkflowActor, tenantId: string,
    dto: { basePaise: number; dueDate: string; interState: boolean; retainerId?: string; idempotencyKey?: string },
  ): Promise<Invoice> {
    if (paise(dto.basePaise, "basePaise") === 0) throw validation("Invoice base must be > 0 paise", "MONEY");
    const gst = computeGst(dto.basePaise, dto.interState);
    // Gap-free allocation inside this tx (Run18, F-362): the counter row
    // increment and the invoice insert commit or roll back together, so
    // a failed creation consumes no number. Single-agency OS: agencyKey
    // is the "agency" sentinel until Agency rows are wired to tenants.
    const financialYear = financialYearOf(this.now());
    const alloc = await this.repo.allocateInvoiceSequence(tx, "agency", "INV", financialYear);
    const number = formatInvoiceNumber(financialYear, alloc.value);
    const invoice = await this.repo.createInvoice(tx, {
      tenantId, number, baseAmountPaise: dto.basePaise,
      cgstPaise: gst.cgstPaise, sgstPaise: gst.sgstPaise, igstPaise: gst.igstPaise,
      totalPaise: gst.totalPaise, status: "DRAFT", dueDate: reqDate(dto.dueDate, "dueDate"),
      currency: "INR", retainerId: dto.retainerId ?? null, idempotencyKey: dto.idempotencyKey ?? null,
      // Sequence provenance columns: persisted on the delegate path;
      // on the stale-client raw-counter path the generated client
      // would reject them, so they stay unset until regeneration
      // (number + audit mode flag carry provenance meanwhile).
      ...(alloc.mode === "delegate"
        ? { series: "INV", financialYear, sequenceValue: alloc.value } : {}),
    } as never);
    await this.repo.appendAudit(tx, actor, "invoice.create", {
      tenantId, targetType: "Invoice", targetId: invoice.id,
      detail: {
        number: invoice.number,
        ...(alloc.mode === "raw-counter"
          ? { sequenceAllocation: "raw_counter_stale_client" } : {}),
      },
    });
    return invoice;
  }

  /** Caller-supplied invoice numbers are REJECTED (Run19; Run18
   *  accepted-and-ignored them, a silent contract change): numbers come
   *  only from the InvoiceSequence counter. Rejecting surfaces caller
   *  bugs instead of persisting a different number than they sent. */
  private rejectCallerNumber(dto: { number?: unknown }): void {
    if (dto.number !== undefined)
      throw validation(
        "Invoice number is allocated by the system; do not supply dto.number",
        "CALLER_INVOICE_NUMBER");
  }
  async createInvoice(actor: WorkflowActor, tenantId: string, dto: {
    number?: string; basePaise: number; dueDate: string; interState: boolean; idempotencyKey?: string;
  }): Promise<Invoice> {
    requireSA(actor, "Money writes");
    this.rejectCallerNumber(dto);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      if (dto.idempotencyKey) {
        const existing = await this.repo.findInvoiceByIdempotencyKey(tx, tenantId, dto.idempotencyKey);
        if (existing) {
          if (existing.baseAmountPaise !== dto.basePaise
              || existing.dueDate.getTime() !== reqDate(dto.dueDate, "dueDate").getTime())
            throw conflict("idempotencyKey already used with a different invoice", "IDEMPOTENCY_CONFLICT");
          return existing; // retried create is a no-op, consumes no number
        }
      }
      if (!(await this.repo.findTenant(tx, tenantId))) throw notFoundOpaque();
      return this.buildInvoice(tx, actor, tenantId, dto);
    });
  }

  /** One invoice per (retainer, periodKey) via the unique idempotencyKey:
   *  a retried generation job returns the existing draft, never double-bills. */
  async generateRetainerInvoice(actor: WorkflowActor, tenantId: string, retainerId: string, dto: {
    periodKey: string; number?: string; dueDate: string; interState: boolean;
  }): Promise<Invoice> {
    requireSA(actor, "Money writes");
    this.rejectCallerNumber(dto);
    const idempotencyKey = `retainer:${retainerId}:${req(dto.periodKey, "periodKey")}`;
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const existing = await this.repo.findInvoiceByIdempotencyKey(tx, tenantId, idempotencyKey);
      if (existing && existing.status !== "VOID") return existing;
      if (existing?.status === "VOID")
        throw conflict("Period invoice was voided; regeneration needs a new periodKey (voided number/key are never reused)", "VOID_PERIOD");
      const r = await this.repo.findRetainer(tx, tenantId, retainerId);
      if (!r) throw notFoundOpaque();
      if (r.status !== "ACTIVE") throw conflict(`Cannot invoice a ${r.status} retainer`, "RETAINER_NOT_ACTIVE");
      const invoice = await this.buildInvoice(tx, actor, tenantId, {
        basePaise: r.amountPaise, dueDate: dto.dueDate,
        interState: dto.interState, retainerId, idempotencyKey,
      });
      const next = advanceBillingDate((r.nextInvoiceAt ?? r.startDate).toISOString(), r.billingCycle);
      if (!(await this.repo.updateRetainer(tx, tenantId, retainerId, r.version, { nextInvoiceAt: new Date(next) }))) stale();
      return invoice;
    });
  }

  private assertInvoiceVisible(actor: WorkflowActor, invoice: Invoice | null): Invoice {
    if (!invoice) throw notFoundOpaque();
    if (actor.role === "CLIENT" && invoice.status === "DRAFT") throw notFoundOpaque();
    return invoice;
  }

  async getInvoice(actor: WorkflowActor, tenantId: string, id: string): Promise<Invoice> {
    requireMoneyVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) =>
      this.assertInvoiceVisible(actor, await this.repo.findInvoice(tx, tenantId, id)));
  }

  async listInvoices(actor: WorkflowActor, tenantId: string): Promise<Invoice[]> {
    requireMoneyVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const rows = await this.repo.listInvoices(tx, tenantId);
      return actor.role === "CLIENT" ? rows.filter((i) => i.status !== "DRAFT") : rows;
    });
  }

  private async moveInvoice(
    actor: WorkflowActor, tenantId: string, id: string,
    from: readonly InvoiceStatus[], to: InvoiceStatus, patch: Record<string, unknown> = {},
  ): Promise<Invoice> {
    requireSA(actor, "Money writes");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const inv = await this.repo.findInvoice(tx, tenantId, id);
      if (!inv) throw notFoundOpaque();
      if (!from.includes(inv.status))
        throw conflict(`Invoice cannot move ${inv.status} -> ${to}`, "INVALID_TRANSITION");
      if (!(await this.repo.updateInvoice(tx, tenantId, id, inv.version, { status: to, ...patch }))) stale();
      await this.repo.appendAudit(tx, actor, `invoice.${to.toLowerCase()}`, { tenantId, targetType: "Invoice", targetId: id });
      return (await this.repo.findInvoice(tx, tenantId, id))!;
    });
  }
  issueInvoice(actor: WorkflowActor, tenantId: string, id: string): Promise<Invoice> {
    return this.moveInvoice(actor, tenantId, id, ["DRAFT"], "ISSUED", { issuedAt: this.now() });
  }
  sendInvoice(actor: WorkflowActor, tenantId: string, id: string): Promise<Invoice> {
    return this.moveInvoice(actor, tenantId, id, ["ISSUED"], "SENT", { sentAt: this.now() });
  }

  async voidInvoice(actor: WorkflowActor, tenantId: string, id: string, reason: string): Promise<Invoice> {
    requireSA(actor, "Money writes");
    req(reason, "reason");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const inv = await this.repo.findInvoice(tx, tenantId, id);
      if (!inv) throw notFoundOpaque();
      if (inv.status === "PAID" || inv.status === "VOID")
        throw conflict(`Invoice is ${inv.status}`, "INVALID_TRANSITION");
      const payments = await this.repo.listPaymentsForInvoice(tx, tenantId, id);
      if (netPaidPaise(payments) > 0)
        throw conflict("Invoice with captured money cannot be voided; refund/credit-note instead", "VOID_AFTER_PAYMENT");
      if (!(await this.repo.updateInvoice(tx, tenantId, id, inv.version, { status: "VOID" }))) stale();
      await this.repo.appendAudit(tx, actor, "invoice.void", {
        tenantId, targetType: "Invoice", targetId: id, detail: { reason: reason.trim() },
      });
      return (await this.repo.findInvoice(tx, tenantId, id))!;
    });
  }

  async disputeInvoice(actor: WorkflowActor, tenantId: string, id: string, reason: string): Promise<Invoice> {
    requireMoneyVisible(actor, tenantId); // SA / assigned AM / owning client
    req(reason, "reason");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const inv = this.assertInvoiceVisible(actor, await this.repo.findInvoice(tx, tenantId, id));
      if (!["SENT", "UNPAID", "PARTIALLY_PAID", "OVERDUE", "PAID"].includes(inv.status))
        throw conflict(`Only a sent or paid invoice can be disputed, invoice is ${inv.status}`, "INVALID_TRANSITION");
      if (!(await this.repo.updateInvoice(tx, tenantId, id, inv.version, { status: "DISPUTED" }))) stale();
      await this.repo.appendAudit(tx, actor, "invoice.dispute", {
        tenantId, targetType: "Invoice", targetId: id, detail: { reason: reason.trim() },
      });
      return (await this.repo.findInvoice(tx, tenantId, id))!;
    });
  }

  /** R35-D (C-04): DISPUTED is never a dead end on the DB path.
   *  SA-only. ACCEPT + creditTotalPaise issues a CreditNote (gap-free
   *  CN serial from InvoiceSequence, tax split proportional to the
   *  invoice's frozen CGST/SGST/IGST share, never above total minus
   *  prior ISSUED/APPLIED credit); REJECT (or ACCEPT without credit)
   *  re-derives status from paid+credited money. Audit + outbox in
   *  the same tx. Replay: idempotencyKey is REQUIRED; the outbox
   *  dedupe row is the replay record (payload carries outcome +
   *  creditNoteId) — a same-key/same-amount replay returns the prior
   *  result, mismatched reuse conflicts, and even if the outbox row
   *  were purged the not-DISPUTED guard refuses a second credit.
   *  Durable idempotency column on CreditNote remains follow-up
   *  (prisma regen unavailable in VM, ECONNRESET). */
  async resolveDispute(actor: WorkflowActor, tenantId: string, id: string, dto: {
    outcome: "ACCEPT" | "REJECT"; note: string;
    creditTotalPaise?: number; idempotencyKey?: string;
  }): Promise<{ invoice: Invoice; creditNote: CreditNote | null }> {
    requireSA(actor, "Money writes");
    req(dto.note, "note");
    if (dto.outcome !== "ACCEPT" && dto.outcome !== "REJECT")
      throw validation("outcome must be ACCEPT or REJECT", "OUTCOME");
    const idempotencyKey = dto.idempotencyKey?.trim() || undefined;
    if (!idempotencyKey)
      throw validation("Dispute resolution requires an idempotencyKey; a keyless retry could double-credit",
        "DISPUTE_RESOLVE_IDEMPOTENCY_REQUIRED");
    if (dto.creditTotalPaise !== undefined) {
      if (dto.outcome !== "ACCEPT")
        throw validation("creditTotalPaise is only valid with outcome ACCEPT", "CREDIT_ON_REJECT");
      if (paise(dto.creditTotalPaise, "creditTotalPaise") === 0)
        throw validation("Credit note must be > 0 paise", "MONEY");
    }
    const dedupeKey = `invoice:${id}:dispute-resolved:${idempotencyKey}`;
    return this.repo.runner.scoped(tenantId, async (tx) => {
      if (!this.repo.creditNotesAvailable(tx))
        throw conflict("Credit-note history is unavailable on this transaction (stale client); refusing to resolve money without it",
          "STALE_CLIENT_UNAVAILABLE");
      const inv = await this.repo.findInvoice(tx, tenantId, id);
      if (!inv) throw notFoundOpaque();
      const prior = await this.repo.findOutboxByDedupe(tx, dedupeKey);
      if (prior) {
        const payload = (prior.payload ?? {}) as Record<string, unknown>;
        if (prior.tenantId !== tenantId || payload.invoiceId !== id
            || payload.outcome !== dto.outcome
            || (payload.creditTotalPaise ?? undefined) !== dto.creditTotalPaise)
          throw conflict("idempotencyKey already used with a different dispute resolution", "IDEMPOTENCY_CONFLICT");
        const notes = await this.repo.listCreditNotesForInvoice(tx, tenantId, id);
        return { invoice: inv, creditNote: notes.find((n) => n.id === payload.creditNoteId) ?? null };
      }
      if (inv.status !== "DISPUTED")
        throw conflict(`Only a DISPUTED invoice can be resolved, invoice is ${inv.status}`, "INVALID_TRANSITION");
      let creditNote: CreditNote | null = null;
      if (dto.outcome === "ACCEPT" && dto.creditTotalPaise !== undefined) {
        const priorCredit = creditedPaise(await this.repo.listCreditNotesForInvoice(tx, tenantId, id));
        if (priorCredit + dto.creditTotalPaise > inv.totalPaise)
          throw conflict("Credit notes exceed the invoice total", "CREDIT_EXCEEDS_INVOICE");
        const taxTotal = inv.cgstPaise + inv.sgstPaise + inv.igstPaise;
        const taxPaise = inv.totalPaise === 0 ? 0
          : Math.round((dto.creditTotalPaise * taxTotal) / inv.totalPaise);
        const fy = financialYearOf(this.now());
        const alloc = await this.repo.allocateInvoiceSequence(tx, "agency", "CN", fy);
        creditNote = await this.repo.createCreditNote(tx, {
          tenantId, invoiceId: id,
          number: formatCreditNoteNumber(fy, alloc.value),
          basePaise: dto.creditTotalPaise - taxPaise, taxPaise,
          totalPaise: dto.creditTotalPaise, reason: dto.note.trim(),
          status: "ISSUED", issuedAt: this.now(),
        });
      }
      // Neutral open state first (refresh skips DISPUTED), then derive.
      if (!(await this.repo.updateInvoice(tx, tenantId, id, inv.version,
        { status: inv.sentAt ? "SENT" : "ISSUED" }))) stale();
      const invoice = await this.refreshInvoiceStatus(tx,
        (await this.repo.findInvoice(tx, tenantId, id))!);
      await this.repo.appendAudit(tx, actor, "invoice.dispute_resolved", {
        tenantId, targetType: "Invoice", targetId: id,
        detail: { outcome: dto.outcome, note: dto.note.trim(),
          creditNoteId: creditNote?.id ?? null,
          creditTotalPaise: dto.creditTotalPaise ?? null, idempotencyKey },
      });
      await this.enqueueOutbox(tx, tenantId, "Invoice", id, "INVOICE_DISPUTE_RESOLVED",
        dedupeKey, { invoiceId: id, outcome: dto.outcome,
          creditTotalPaise: dto.creditTotalPaise, creditNoteId: creditNote?.id ?? null });
      return { invoice, creditNote };
    });
  }

  async listCreditNotes(actor: WorkflowActor, tenantId: string, invoiceId: string): Promise<CreditNote[]> {
    requireMoneyVisible(actor, tenantId);
    return this.repo.runner.scoped(tenantId, async (tx) => {
      this.assertInvoiceVisible(actor, await this.repo.findInvoice(tx, tenantId, invoiceId));
      return this.repo.listCreditNotesForInvoice(tx, tenantId, invoiceId);
    });
  }

  /** Allocate a payment event to an invoice, atomically: Payment row +
   *  derived invoice status/paidAt + audit + outbox in one tx. Duplicate
   *  providerPaymentId with same amount = idempotent replay; different
   *  amount/invoice = conflict, never a silent second credit. */
  async recordPayment(actor: WorkflowActor, tenantId: string, invoiceId: string, dto: {
    amountPaise: number; provider: string; providerPaymentId?: string; method?: string;
    status?: Extract<PaymentStatus, "CAPTURED" | "FAILED" | "INITIATED">; capturedAt?: string;
  }): Promise<{ payment: Payment; invoice: Invoice; unallocatedPaise: number }> {
    requireSA(actor, "Money writes");
    if (paise(dto.amountPaise, "amountPaise") === 0) throw validation("Payment must be > 0 paise", "MONEY");
    req(dto.provider, "provider");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      if (!this.repo.creditNotesAvailable(tx))
        throw conflict("Credit-note history is unavailable on this transaction (stale client); refusing to move money without it",
          "STALE_CLIENT_UNAVAILABLE");
      const inv = await this.repo.findInvoice(tx, tenantId, invoiceId);
      if (!inv) throw notFoundOpaque();
      if (dto.providerPaymentId) {
        const dup = await this.repo.findPaymentByProviderId(tx, dto.providerPaymentId);
        if (dup) {
          if (dup.tenantId !== tenantId || dup.invoiceId !== invoiceId || dup.amountPaise !== dto.amountPaise)
            throw conflict("providerPaymentId already recorded with different invoice/amount", "PAYMENT_ID_CONFLICT");
          const payments = await this.repo.listPaymentsForInvoice(tx, tenantId, invoiceId);
          return { payment: dup, invoice: inv, unallocatedPaise: Math.max(0, netPaidPaise(payments) - inv.totalPaise) };
        }
      }
      if (inv.status === "DRAFT" || inv.status === "VOID")
        throw conflict(`Cannot record payment on a ${inv.status} invoice`, "INVALID_TRANSITION");
      const status = dto.status ?? "CAPTURED";
      const payment = await this.repo.createPayment(tx, {
        tenantId, invoiceId, provider: dto.provider,
        providerPaymentId: dto.providerPaymentId ?? null, amountPaise: dto.amountPaise,
        currency: "INR", method: dto.method ?? null, status,
        capturedAt: status === "CAPTURED" ? (optDate(dto.capturedAt, "capturedAt") ?? this.now()) : null,
      });
      const invoice = await this.refreshInvoiceStatus(tx, inv);
      const payments = await this.repo.listPaymentsForInvoice(tx, tenantId, invoiceId);
      await this.repo.appendAudit(tx, actor, "payment.record", {
        tenantId, targetType: "Payment", targetId: payment.id,
        detail: { invoiceId, status, amountPaise: dto.amountPaise },
      });
      if (status === "CAPTURED") {
        await this.enqueueOutbox(tx, tenantId, "Invoice", invoiceId, "PAYMENT_CAPTURED",
          `payment:${payment.id}:captured`, { invoiceId, amountPaise: dto.amountPaise });
      }
      return { payment, invoice, unallocatedPaise: Math.max(0, netPaidPaise(payments) + creditedPaise(await this.repo.listCreditNotesForInvoice(tx, tenantId, invoiceId)) - invoice.totalPaise) };
    });
  }

  /** Partial or full refund (Run18, F-362). Cumulative refundedPaise on
   *  the Payment + an append-only PaymentRefund row, invoice status
   *  re-derived, audit + outbox — all in one tx. Replay safety:
   *  idempotencyKey and/or providerRefundId is REQUIRED (Run19; it was
   *  optional and a keyless retry double-refunded). A replay with the
   *  same key/id + same payment/amount returns the payment unchanged,
   *  a mismatched reuse is a conflict. Over-refund and non-positive amounts
   *  are refused; a legacy PARTIALLY_REFUNDED row whose prior refund
   *  amount is unknown (refundedPaise = 0) is refused, never guessed. */
  async refundPayment(
    actor: WorkflowActor, tenantId: string, paymentId: string, amountPaise: number,
    opts: { idempotencyKey?: string; providerRefundId?: string; reason?: string } = {},
  ): Promise<Payment> {
    requireSA(actor, "Money writes");
    if (paise(amountPaise, "amountPaise") === 0)
      throw validation("Refund must be > 0 paise", "MONEY");
    const idempotencyKey = opts.idempotencyKey?.trim() || undefined;
    const providerRefundId = opts.providerRefundId?.trim() || undefined;
    if (!idempotencyKey && !providerRefundId)
      throw validation(
        "Refund requires an idempotencyKey and/or providerRefundId; a keyless retry would double-refund",
        "REFUND_IDEMPOTENCY_REQUIRED");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      if (!this.repo.creditNotesAvailable(tx))
        throw conflict("Credit-note history is unavailable on this transaction (stale client); refusing to move money without it",
          "STALE_CLIENT_UNAVAILABLE");
      if (!this.repo.refundHistoryAvailable(tx))
        throw conflict(
          "Refund history is unavailable on this transaction (stale client, F-368); refusing to move money without an auditable, idempotent record",
          "STALE_CLIENT_UNAVAILABLE");
      const p = await this.repo.findPayment(tx, tenantId, paymentId) as PaymentRow | null;
      if (!p) throw notFoundOpaque();
      const prior = (idempotencyKey
        ? await this.repo.findRefundByIdempotencyKey(tx, idempotencyKey) : null)
        ?? (providerRefundId
          ? await this.repo.findRefundByProviderId(tx, providerRefundId) : null);
      if (prior) {
        if (prior.tenantId !== tenantId || prior.paymentId !== paymentId
            || prior.amountPaise !== amountPaise)
          throw conflict("Refund idempotency key/provider id already used with a different refund", "IDEMPOTENCY_CONFLICT");
        return p; // replay is a no-op, money never moves twice
      }
      if (p.status !== "CAPTURED" && p.status !== "PARTIALLY_REFUNDED")
        throw conflict(`Only captured money can be refunded, payment is ${p.status}`, "INVALID_TRANSITION");
      const alreadyRefunded = p.refundedPaise ?? 0;
      if (p.status === "PARTIALLY_REFUNDED" && alreadyRefunded === 0)
        throw conflict("Payment is PARTIALLY_REFUNDED but its prior refunded amount is unknown (pre-Run18 row); reconcile manually before refunding more", "REFUND_STATE_UNKNOWN");
      if (alreadyRefunded + amountPaise > p.amountPaise)
        throw conflict(`Refund of ${amountPaise} paise exceeds remaining captured ${p.amountPaise - alreadyRefunded} paise`, "REFUND_EXCEEDS_CAPTURED");
      const refundedPaise = alreadyRefunded + amountPaise;
      const status: PaymentStatus = refundedPaise === p.amountPaise ? "REFUNDED" : "PARTIALLY_REFUNDED";
      if (!(await this.repo.updatePayment(tx, tenantId, paymentId, p.version,
        { status, refundedPaise } as never))) stale();
      const refundRow = await this.repo.createPaymentRefund(tx, {
        tenantId, paymentId, invoiceId: p.invoiceId, amountPaise,
        providerRefundId: providerRefundId ?? null,
        idempotencyKey: idempotencyKey ?? null,
        reason: opts.reason?.trim() || null, createdById: actor.id,
      });
      const inv = await this.repo.findInvoice(tx, tenantId, p.invoiceId);
      if (inv) await this.refreshInvoiceStatus(tx, inv);
      await this.repo.appendAudit(tx, actor, "payment.refund", {
        tenantId, targetType: "Payment", targetId: paymentId,
        detail: { amountPaise, refundedPaise, status, refundId: refundRow.id },
      });
      await this.enqueueOutbox(tx, tenantId, "Invoice", p.invoiceId, "PAYMENT_REFUNDED",
        `payment:${paymentId}:refund:${refundRow.id}`,
        { invoiceId: p.invoiceId, amountPaise, refundedPaise });
      return (await this.repo.findPayment(tx, tenantId, paymentId))!;
    });
  }

  private async refreshInvoiceStatus(tx: WorkflowTx, inv: Invoice): Promise<Invoice> {
    if (inv.status === "DRAFT" || inv.status === "VOID" || inv.status === "DISPUTED") return inv;
    const payments = await this.repo.listPaymentsForInvoice(tx, inv.tenantId, inv.id);
    const paid = netPaidPaise(payments);
    const credited = creditedPaise(
      await this.repo.listCreditNotesForInvoice(tx, inv.tenantId, inv.id));
    const balance = inv.totalPaise - paid - credited;
    let status: InvoiceStatus;
    if (balance <= 0) status = "PAID";
    else if (this.now().getTime() > inv.dueDate.getTime()) status = "OVERDUE";
    else if (paid + credited > 0) status = "PARTIALLY_PAID";
    else status = inv.sentAt ? (inv.status === "UNPAID" ? "UNPAID" : "SENT") : "ISSUED";
    const ok = await this.repo.updateInvoice(tx, inv.tenantId, inv.id, inv.version, {
      status, paidAt: balance <= 0 ? (inv.paidAt ?? this.now()) : null,
    });
    if (!ok) stale();
    return (await this.repo.findInvoice(tx, inv.tenantId, inv.id))!;
  }

  async recordCost(actor: WorkflowActor, tenantId: string | null, dto: {
    category: "STAFF_TIME" | "FREELANCER" | "AD_SPEND_PASS_THROUGH" | "TOOLING" | "PRODUCTION" | "OTHER";
    amountPaise: number; incurredAt: string; description?: string; projectId?: string;
  }) {
    requireSA(actor, "Money writes");
    paise(dto.amountPaise, "amountPaise");
    return this.repo.runner.scoped(tenantId, async (tx) => {
      const cost = await this.repo.createCost(tx, {
        tenantId, projectId: dto.projectId ?? null, category: dto.category,
        amountPaise: dto.amountPaise, currency: "INR",
        incurredAt: reqDate(dto.incurredAt, "incurredAt"),
        description: dto.description ?? null, createdById: actor.id,
      });
      await this.repo.appendAudit(tx, actor, "cost.record", { tenantId, targetType: "CostEntry", targetId: cost.id });
      return cost;
    });
  }

  /** Margin summary from DB rows. Client never sees agency margin;
   *  Admin/Team opaque (zero money). Revenue is ex-GST base.
   *  R35-D (C-06): optional period [periodFrom, periodTo) bounds
   *  revenue/GST (issuedAt), cash (capturedAt), costs (incurredAt)
   *  and credit notes (issuedAt); outstanding/ageing stay as-of-now
   *  all-time and are labelled as such. DISPUTED base is excluded
   *  from revenue and reported separately (never silently counted);
   *  ISSUED/APPLIED credit notes subtract base+tax from revenue/GST
   *  and from outstanding. No period = all-time (prior behaviour,
   *  minus the disputed/credit corrections). */
  async financeSummary(actor: WorkflowActor, tenantId: string,
    opts: { periodFrom?: string; periodTo?: string } = {}) {
    requireMoneyVisible(actor, tenantId);
    if (actor.role === "CLIENT") throw forbidden("Agency margin/cost summary is not a client view");
    const from = opts.periodFrom ? reqDate(opts.periodFrom, "periodFrom") : null;
    const to = opts.periodTo ? reqDate(opts.periodTo, "periodTo") : null;
    if (from && to && from.getTime() >= to.getTime())
      throw validation("periodFrom must be before periodTo", "PERIOD");
    const inPeriod = (d: Date | null | undefined): boolean =>
      (!from && !to) || (!!d && (!from || d.getTime() >= from.getTime())
        && (!to || d.getTime() < to.getTime()));
    return this.repo.runner.scoped(tenantId, async (tx) => {
      if (!this.repo.creditNotesAvailable(tx))
        throw conflict("Credit-note history is unavailable on this transaction (stale client); refusing to report money without it",
          "STALE_CLIENT_UNAVAILABLE");
      // D-17: paginated all-rows readers — no silent 500/1000 caps.
      const allInvoices = (await this.repo.listInvoicesForSummary(tx, tenantId))
        .filter((i) => i.status !== "DRAFT" && i.status !== "VOID");
      const payments = await this.repo.listPaymentsForTenantForSummary(tx, tenantId);
      const costs = await this.repo.listCostsForSummary(tx, tenantId);
      const creditNotes = (await this.repo.listCreditNotesForSummary(tx, tenantId))
        .filter((n) => n.status === "ISSUED" || n.status === "APPLIED");
      const paidByInvoice = new Map<string, number>();
      for (const pay of payments) {
        paidByInvoice.set(pay.invoiceId, (paidByInvoice.get(pay.invoiceId) ?? 0) + netPaymentPaise(pay as PaymentRow));
      }
      const creditByInvoice = new Map<string, number>();
      for (const n of creditNotes)
        creditByInvoice.set(n.invoiceId, (creditByInvoice.get(n.invoiceId) ?? 0) + n.totalPaise);
      const now = this.now().getTime();
      const ageing = { current: 0, d1_7: 0, d8_15: 0, d16_30: 0, d30plus: 0 };
      let outstanding = 0, overdue = 0, disputedOutstanding = 0;
      for (const inv of allInvoices) {
        const balance = Math.max(0, inv.totalPaise
          - (paidByInvoice.get(inv.id) ?? 0) - (creditByInvoice.get(inv.id) ?? 0));
        outstanding += balance;
        if (inv.status === "DISPUTED") disputedOutstanding += balance;
        if (balance > 0) {
          const days = Math.floor((now - inv.dueDate.getTime()) / 86_400_000);
          if (days <= 0) ageing.current += balance;
          else if (days <= 7) ageing.d1_7 += balance;
          else if (days <= 15) ageing.d8_15 += balance;
          else if (days <= 30) ageing.d16_30 += balance;
          else ageing.d30plus += balance;
          if (days > 0) overdue += balance;
        }
      }
      const periodInvoices = allInvoices.filter((i) => inPeriod(i.issuedAt ?? i.createdAt));
      const revenueInvoices = periodInvoices.filter((i) => i.status !== "DISPUTED");
      const revenueIds = new Set(revenueInvoices.map((i) => i.id));
      // Credit subtracts only where its invoice counted in revenue
      // (a disputed invoice's credit must not double-subtract).
      const periodCredit = creditNotes.filter((n) =>
        revenueIds.has(n.invoiceId) && inPeriod(n.issuedAt ?? n.createdAt));
      const creditBase = periodCredit.reduce((sum, n) => sum + n.basePaise, 0);
      const creditTax = periodCredit.reduce((sum, n) => sum + n.taxPaise, 0);
      const cash = payments
        .filter((pay) => pay.capturedAt && inPeriod(pay.capturedAt))
        .reduce((sum, pay) => sum + netPaymentPaise(pay as PaymentRow), 0);
      const revenueExGst = revenueInvoices.reduce((sum, i) => sum + i.baseAmountPaise, 0) - creditBase;
      const cost = costs.filter((c) => inPeriod(c.incurredAt))
        .reduce((sum, c) => sum + c.amountPaise, 0);
      return {
        tenantId, revenueExGstPaise: revenueExGst,
        gstOnIssuedPaise: revenueInvoices.reduce((sum, i) => sum + i.cgstPaise + i.sgstPaise + i.igstPaise, 0) - creditTax,
        cashReceivedPaise: cash, outstandingPaise: outstanding, overduePaise: overdue,
        costPaise: cost, marginPaise: revenueExGst - cost, ageing,
        creditNotesPaise: periodCredit.reduce((sum, n) => sum + n.totalPaise, 0),
        creditBasePaise: creditBase, creditTaxPaise: creditTax,
        disputedBasePaise: periodInvoices.filter((i) => i.status === "DISPUTED")
          .reduce((sum, i) => sum + i.baseAmountPaise, 0),
        disputedOutstandingPaise: disputedOutstanding,
        periodFrom: from?.toISOString() ?? null,
        periodTo: to?.toISOString() ?? null,
        outstandingAsOf: new Date(now).toISOString(),
      };
    });
  }
}

/** Net collected paise for one payment: captured minus refunded.
 *  REFUNDED is 0 even for legacy rows whose refundedPaise was never
 *  backfilled. A legacy PARTIALLY_REFUNDED row with refundedPaise = 0
 *  still counts in full — its prior refund is unknown and is never
 *  guessed; refundPayment refuses to touch such rows. */
export function netPaymentPaise(p: PaymentRow): number {
  if (p.status === "REFUNDED") return 0;
  if (p.status !== "CAPTURED" && p.status !== "PARTIALLY_REFUNDED") return 0;
  return Math.max(0, p.amountPaise - (p.refundedPaise ?? 0));
}
export function netPaidPaise(payments: readonly Payment[]): number {
  return payments.reduce((sum, p) => sum + netPaymentPaise(p as PaymentRow), 0);
}

/** R35-D: receivable reduction from credit notes. Only ISSUED/APPLIED
 *  count; DRAFT/VOID notes never move money. */
export function creditedPaise(notes: readonly CreditNote[]): number {
  return notes
    .filter((n) => n.status === "ISSUED" || n.status === "APPLIED")
    .reduce((sum, n) => sum + n.totalPaise, 0);
}
