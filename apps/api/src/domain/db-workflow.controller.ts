// Run17 Track D — HTTP layer over the DB-backed workflow services.
// Actor identity comes ONLY from the guard-installed tenant context.
// Routes are tenant-scoped in the path; services re-check scope/money/
// maker law before any query, and repository queries carry tenantId.
// Preview-as-member is read-only: mutations refuse inside a preview.
// NOTE: these routes persist to Postgres via scoped Prisma; until a real
// DB is connected they fail closed (DATABASE_NOT_CONFIGURED), never fake.
import { Body, Controller, Get, HttpException, Param, Patch, Post, Query } from "@nestjs/common";
import { Roles } from "../auth/roles.decorator";
import { assertNotPreviewMutation, getTenantContext } from "../tenancy/tenant-context";
import { DbContentWorkflowService } from "./db-content-workflow.service";
import { DbLifecycleFinanceService } from "./db-lifecycle-finance.service";
import { idempotencyKey, optString, reqString, validateDto, type DtoSpec } from "./dto-validation";
import { DomainError, mapInfraError } from "./errors";
import type { WorkflowActor } from "./db-workflow-repository";
import { DbInvoiceService } from "../finance/db-invoice.service";
import {
  requestInvoiceDelivery, requestInvoicePdf, requestPaymentLink,
} from "../finance/invoice-slots";

@Roles("SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM", "CLIENT")
@Controller("workflows")
export class DbWorkflowController {
  constructor(
    private readonly lifecycleFinance: DbLifecycleFinanceService,
    private readonly content: DbContentWorkflowService,
    // R27-G: invoice create/retainer-generate/issue/read + PDF/
    // delivery/payment-link slots run on DbInvoiceService (derived
    // place-of-supply + frozen GST snapshot, C-01). Default keeps the
    // run18 test subclass (2-arg super) working; Nest resolves the
    // DomainModule provider in production.
    private readonly dbInvoice: DbInvoiceService = new DbInvoiceService(),
  ) {}
  private actor(): WorkflowActor {
    const ctx = getTenantContext();
    return {
      id: ctx.userId, role: ctx.role, tenantId: ctx.tenantId,
      accessibleTenantIds: ctx.accessibleTenantIds,
      assignedTenantIds: ctx.assignedTenantIds,
      contactType: ctx.contactType ?? null, isActive: ctx.isActive,
      powerGrants: ctx.grants,
    };
  }
  private async run<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) {
      const mapped = mapInfraError(e);
      if (mapped instanceof DomainError)
        throw new HttpException(mapped.toJSON(), mapped.httpStatus);
      throw mapped;
    }
  }
  /** R25 DTO validation (D-30): unknown field / wrong type = 400. */
  private v<T>(b: unknown, spec: DtoSpec): T {
    assertNotPreviewMutation(); // preview refusal precedes DTO errors
    try { return validateDto<T>(b, spec); } catch (e) {
      if (e instanceof DomainError) throw new HttpException(e.toJSON(), e.httpStatus);
      throw e;
    }
  }
  private write<T>(fn: () => Promise<T>): Promise<T> {
    assertNotPreviewMutation();
    return this.run(fn);
  }

  // Lifecycle
  @Get("leads") listLeads(): Promise<unknown> { return this.run(() => this.lifecycleFinance.listLeads(this.actor())); }
  @Post("leads") createLead(@Body() b: unknown): Promise<unknown> { return this.write(() => this.lifecycleFinance.createLead(this.actor(),this.v(b, { contactName: reqString(), source: reqString(200), niche: reqString(100), ownerId: optString(), nextFollowUpAt: optString(100) }))); }
  @Patch("leads/:id/stage") moveLead(@Param("id") id: string, @Body() raw: unknown): Promise<unknown> {
    const b = this.v<{ to: never; lostReason?: string; expectedVersion?: number }>(raw, { to: reqString(50), lostReason: optString(1000), expectedVersion: { kind: "number", integer: true, min: 0 } });
    return this.write(() => this.lifecycleFinance.moveLead(this.actor(), id, b.to, b));
  }
  @Post("leads/:id/proposals") createProposal(@Param("id") id: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.createProposal(this.actor(), id,this.v(b, { title: reqString(), amountPaise: { kind: "number", integer: true, min: 0 }, validUntil: optString(100) })));
  }
  @Patch("proposals/:id/transition") transitionProposal(@Param("id") id: string, @Body() raw: unknown): Promise<unknown> {
    const b = this.v<{ to: never }>(raw, { to: reqString(50) });
    return this.write(() => this.lifecycleFinance.transitionProposal(this.actor(), id, b.to));
  }
  @Post("leads/:id/convert") convert(@Param("id") id: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.convertLeadToClient(this.actor(), id,this.v(b, { clientName: reqString(), legalName: optString(), accountManagerId: reqString(), signatureProof: { kind: "object", required: true } })));
  }
  @Get("clients/:tenantId") getClient(@Param("tenantId") tenantId: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.getClient(this.actor(), tenantId));
  }
  // Onboarding gate + prerequisites (D-05)
  @Get("clients/:tenantId/onboarding-checklist")
  onboardingChecklist(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.getOnboardingChecklist(this.actor(), t));
  }
  @Post("clients/:tenantId/contacts")
  createContact(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.createClientContact(this.actor(), t,this.v(b, { name: reqString(), email: optString(320), phone: optString(50), contactType: optString(50), isPrimary: { kind: "boolean" } })));
  }
  @Get("clients/:tenantId/contacts")
  listContacts(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.listClientContacts(this.actor(), t));
  }
  @Patch("clients/:tenantId/contacts/:contactId/deactivate")
  deactivateContact(@Param("tenantId") t: string, @Param("contactId") c: string): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.deactivateClientContact(this.actor(), t, c));
  }
  @Post("clients/:tenantId/business-units")
  createBusinessUnit(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.createBusinessUnit(this.actor(), t,this.v(b, { name: reqString(), niche: reqString(100), headlineKpi: reqString(), subType: optString(100) })));
  }
  @Get("clients/:tenantId/business-units")
  listBusinessUnits(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.listBusinessUnits(this.actor(), t));
  }
  @Post("clients/:tenantId/tax-profiles")
  createTaxProfile(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.createTaxProfile(this.actor(), t,this.v(b, { legalName: optString(), gstin: optString(20), placeOfSupply: optString(10), sacCode: optString(20), gstRateBps: { kind: "number", integer: true, min: 0 }, isDefault: { kind: "boolean" } })));
  }
  @Get("clients/:tenantId/tax-profiles")
  listTaxProfiles(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.listTaxProfiles(this.actor(), t));
  }
  @Post("clients/:tenantId/contracts")
  createContract(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.createContract(this.actor(), t,this.v(b, { startDate: reqString(100), endDate: reqString(100), documentUrl: optString(2000), signatureProof: { kind: "object" } })));
  }
  @Get("clients/:tenantId/contracts")
  listContracts(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.listContracts(this.actor(), t));
  }
  @Post("clients/:tenantId/account-manager")
  assignAccountManager(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.assignAccountManager(this.actor(), t,this.v(b, { userId: reqString(), reason: reqString(1000) })));
  }
  @Patch("clients/:tenantId/transition") transitionClient(
    @Param("tenantId") tenantId: string, @Body() raw: unknown,
  ): Promise<unknown> {
    const b = this.v<{ to: never; expectedVersion?: number; churnReason?: string; churnNote?: string }>(raw, { to: reqString(50), expectedVersion: { kind: "number", integer: true, min: 0 }, churnReason: optString(50), churnNote: optString(2000) });
    return this.write(() => this.lifecycleFinance.transitionClient(this.actor(), tenantId, b.to, b.expectedVersion, b));
  }

  // Finance (Admin zero money enforced in service; opaque not_found)
  @Post("clients/:tenantId/retainers") createRetainer(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.createRetainer(this.actor(), t,this.v(b, { amountPaise: { kind: "number", required: true, integer: true, min: 0 }, billingCycle: { kind: "string", required: true, enum: ["MONTHLY", "QUARTERLY", "ANNUAL"] }, startDate: reqString(100), endDate: optString(100), contractId: optString(), contractedHoursPerCycle: { kind: "number", min: 0 }, rollover: { kind: "object" } })));
  }
  @Get("clients/:tenantId/retainers/:id") getRetainer(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.getRetainer(this.actor(), t, id));
  }
  @Patch("clients/:tenantId/retainers/:id/transition") transitionRetainer(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() raw: unknown,
  ): Promise<unknown> { const b = this.v<{ to: never }>(raw, { to: reqString(50) }); return this.write(() => this.lifecycleFinance.transitionRetainer(this.actor(), t, id, b.to)); }
  @Post("clients/:tenantId/retainers/:id/invoices") generateInvoice(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown,
  ): Promise<unknown> { return this.write(() => this.dbInvoice.generateRetainerInvoice(this.actor(), t, id,this.v(b, { periodKey: reqString(100), dueDate: reqString(100) }))); }
  @Post("clients/:tenantId/invoices") createInvoice(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.dbInvoice.createInvoice(this.actor(), t,this.v(b, { basePaise: { kind: "number", required: true, integer: true, min: 0 }, dueDate: reqString(100), idempotencyKey })));
  }
  @Get("clients/:tenantId/invoices") listInvoices(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.listInvoices(this.actor(), t));
  }
  @Get("clients/:tenantId/invoices/:id") getInvoice(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.run(() => this.dbInvoice.getInvoice(this.actor(), t, id));
  }
  @Post("clients/:tenantId/invoices/:id/issue") issue(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.write(() => this.dbInvoice.issueInvoice(this.actor(), t, id));
  }
  // R27-D slots (C-03): validate money law + frozen snapshot, then
  // honest NOT_CONNECTED / SETUP_PENDING_NOT_SENT — no fake PDF bytes,
  // sentAt, SENT flip, or payment URL until providers are connected.
  @Post("clients/:tenantId/invoices/:id/pdf")
  invoicePdf(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.write(async () =>
      requestInvoicePdf(this.actor(), await this.dbInvoice.getInvoice(this.actor(), t, id)));
  }
  @Post("clients/:tenantId/invoices/:id/delivery")
  invoiceDelivery(@Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown): Promise<unknown> {
    const dto = this.v<{ channel: "EMAIL" | "WHATSAPP"; recipient: string }>(b, { channel: { kind: "string", required: true, enum: ["EMAIL", "WHATSAPP"] }, recipient: reqString(320) });
    return this.write(async () =>
      requestInvoiceDelivery(this.actor(), await this.dbInvoice.getInvoice(this.actor(), t, id), dto));
  }
  @Post("clients/:tenantId/invoices/:id/payment-link")
  invoicePaymentLink(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    // No caller paidPaise: outstanding must come from DB payments, not
    // the caller. Until that sum is wired the slot reports the full
    // total and NOT_CONNECTED (no link is created either way).
    return this.write(async () =>
      requestPaymentLink(this.actor(), await this.dbInvoice.getInvoice(this.actor(), t, id)));
  }
  // POST .../invoices/:id/send RETIRED R28-B: it flipped SENT + sentAt
  // with no delivery provider — a fake delivery claim. Honest path is
  // POST .../invoices/:id/delivery (NOT_CONNECTED slot, R27-D).
  // Lifecycle sendInvoice stays service/test-only; do not rewire HTTP.
  @Post("clients/:tenantId/invoices/:id/void") voidInvoice(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() raw: unknown,
  ): Promise<unknown> { return this.write(() => this.lifecycleFinance.voidInvoice(this.actor(), t, id, this.v<{ reason: string }>(raw, { reason: reqString(2000) }).reason)); }
  @Post("clients/:tenantId/invoices/:id/dispute") dispute(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() raw: unknown,
  ): Promise<unknown> { return this.write(() => this.lifecycleFinance.disputeInvoice(this.actor(), t, id, this.v<{ reason: string }>(raw, { reason: reqString(2000) }).reason)); }
  // R35-D (C-04): dispute exit + credit-note read. SA resolves;
  // no web caller yet (route-accounting disabled-with-reason).
  @Post("clients/:tenantId/invoices/:id/dispute/resolve")
  resolveDispute(@Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown): Promise<unknown> {
    const dto = this.v<{ outcome: "ACCEPT" | "REJECT"; note: string; creditTotalPaise?: number; idempotencyKey?: string }>(b,
      { outcome: { kind: "string", required: true, enum: ["ACCEPT", "REJECT"] }, note: reqString(2000),
        creditTotalPaise: { kind: "number", integer: true, min: 0 }, idempotencyKey });
    return this.write(() => this.lifecycleFinance.resolveDispute(this.actor(), t, id, dto));
  }
  @Get("clients/:tenantId/invoices/:id/credit-notes")
  listCreditNotes(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.listCreditNotes(this.actor(), t, id));
  }
  @Post("clients/:tenantId/invoices/:id/payments") recordPayment(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown,
  ): Promise<unknown> { return this.write(() => this.lifecycleFinance.recordPayment(this.actor(), t, id,this.v(b, { amountPaise: { kind: "number", required: true, integer: true, min: 0 }, provider: reqString(100), providerPaymentId: optString(), method: optString(100), status: { kind: "string", enum: ["CAPTURED", "FAILED", "INITIATED"] }, capturedAt: optString(100) }))); }
  @Post("clients/:tenantId/payments/:id/refund") refund(
    @Param("tenantId") t: string, @Param("id") id: string,
    @Body() raw: unknown,
  ): Promise<unknown> {
    const b = this.v<{ amountPaise: number; idempotencyKey?: string; providerRefundId?: string; reason?: string }>(raw, { amountPaise: { kind: "number", required: true, integer: true, min: 0 }, idempotencyKey, providerRefundId: optString(), reason: optString(2000) });
    return this.write(() => this.lifecycleFinance.refundPayment(this.actor(), t, id, b.amountPaise, b));
  }
  @Post("clients/:tenantId/costs") recordCost(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.lifecycleFinance.recordCost(this.actor(), t,this.v(b, { category: reqString(100), amountPaise: { kind: "number", required: true, integer: true, min: 0 }, incurredAt: reqString(100), description: optString(2000), projectId: optString() })));
  }
  @Get("clients/:tenantId/finance-summary") financeSummary(
    @Param("tenantId") t: string,
    @Query("periodFrom") periodFrom?: string, @Query("periodTo") periodTo?: string,
  ): Promise<unknown> {
    return this.run(() => this.lifecycleFinance.financeSummary(this.actor(), t, { periodFrom, periodTo }));
  }

  // Approvals (version-lock decisions)
  @Post("clients/:tenantId/approvals") createApproval(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.content.createApproval(this.actor(), t,this.v(b, { fileId: reqString(), fileVersion: { kind: "number", required: true, integer: true, min: 0 }, sha256: reqString(128), title: optString(), subjectType: optString(100), subjectId: optString(), assignedApproverId: reqString(), dueAt: optString(100) })));
  }
  @Get("clients/:tenantId/approvals/:id") getApproval(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.run(() => this.content.getApproval(this.actor(), t, id));
  }
  @Post("clients/:tenantId/approvals/:id/decide") decide(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown,
  ): Promise<unknown> { return this.write(() => this.content.decideApproval(this.actor(), t, id,this.v(b, { decision: { kind: "string", required: true, enum: ["APPROVED", "CHANGES_REQUESTED", "REJECTED"] }, expectedVersion: { kind: "number", required: true, integer: true, min: 0 }, expectedRevision: { kind: "number", required: true, integer: true, min: 0 }, comment: optString(2000) }))); }
  /** Maker outcome return (B-03): outcome + change note, maker/decider/SA/Admin. */
  @Get("clients/:tenantId/approvals/:id/outcome") approvalOutcome(
    @Param("tenantId") t: string, @Param("id") id: string,
  ): Promise<unknown> { return this.run(() => this.content.getApprovalOutcome(this.actor(), t, id)); }
  @Post("clients/:tenantId/approvals/:id/versions") submitVersion(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown,
  ): Promise<unknown> { return this.write(() => this.content.submitApprovalVersion(this.actor(), t, id,this.v(b, { sha256: reqString(128), fileId: optString(), fileVersion: { kind: "number", required: true, integer: true, min: 0 }, expectedRevision: { kind: "number", required: true, integer: true, min: 0 } }))); }

  // Reports / metrics
  @Post("clients/:tenantId/reports") createReport(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.content.createReport(this.actor(), t,this.v(b, { title: reqString(), periodStart: reqString(100), periodEnd: reqString(100), source: reqString(200), lastSyncAt: reqString(100), timezone: optString(100), currency: optString(10), attributionWindow: optString(200) })));
  }
  @Get("clients/:tenantId/reports") listReports(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.content.listReports(this.actor(), t));
  }
  @Get("clients/:tenantId/reports/:id") getReport(@Param("tenantId") t: string, @Param("id") id: string): Promise<unknown> {
    return this.run(() => this.content.getReport(this.actor(), t, id));
  }
  @Post("clients/:tenantId/reports/:id/sections") upsertSection(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown,
  ): Promise<unknown> { return this.write(() => this.content.upsertReportSection(this.actor(), t, id,this.v(b, { kind: reqString(50), title: reqString(), body: optString(20000), sortOrder: { kind: "number", required: true, integer: true }, source: optString(200), attributionWindow: optString(200), lastSyncAt: optString(100), figures: { kind: "any" } }))); }
  @Patch("clients/:tenantId/reports/:id/verdict") setVerdict(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() b: unknown,
  ): Promise<unknown> { return this.write(() => this.content.setReportVerdict(this.actor(), t, id,this.v(b, { verdict: reqString(5000), badNews: reqString(5000), mismatchVariancePct: { kind: "number" }, mismatchNote: optString(2000) }))); }
  @Patch("clients/:tenantId/reports/:id/transition") transitionReport(
    @Param("tenantId") t: string, @Param("id") id: string, @Body() raw: unknown,
  ): Promise<unknown> { const b = this.v<{ to: never }>(raw, { to: reqString(50) }); return this.write(() => this.content.transitionReport(this.actor(), t, id, b.to)); }
  @Post("clients/:tenantId/metrics") ingestMetric(@Param("tenantId") t: string, @Body() b: unknown): Promise<unknown> {
    return this.write(() => this.content.ingestMetric(this.actor(), t,this.v(b, { platform: reqString(100), metric: reqString(200), date: reqString(100), value: { kind: "number", required: true }, dimensions: { kind: "object" }, attributionWindow: optString(200), sourceUpdatedAt: optString(100), kpiSlot: optString(100), sourceLabel: optString(200), cohortLabel: optString(200) })));
  }
  @Get("clients/:tenantId/metrics") queryMetrics(@Param("tenantId") t: string): Promise<unknown> {
    return this.run(() => this.content.queryMetrics(this.actor(), t));
  }

  // Notification outbox (SA only in service)
  @Post("outbox") enqueue(@Body() b: unknown): Promise<unknown> {
    return this.write(() => this.content.enqueueNotification(this.actor(),this.v(b, { tenantId: { kind: "any" }, aggregateType: reqString(100), aggregateId: reqString(), eventType: reqString(100), dedupeKey: reqString(500), recipientId: reqString(), recipientTenantId: { kind: "any" }, audience: reqString(50), channel: reqString(50), payload: { kind: "object" }, availableAt: optString(100) })));
  }
  @Get("outbox") listOutbox(): Promise<unknown> { return this.run(() => this.content.listOutbox(this.actor())); }
  @Post("outbox/:id/replay") replay(@Param("id") id: string, @Body() raw: unknown): Promise<unknown> {
    return this.write(() => this.content.replayDeadLetter(this.actor(), id, this.v<{ reason: string }>(raw, { reason: reqString(2000) }).reason));
  }

  // F-120 tracker (SA only in service)
  @Post("f120/items") addF120(@Body() b: unknown): Promise<unknown> {
    return this.write(() => this.content.addF120Item(this.actor(),this.v(b, { surface: reqString(200), accountLabel: optString(), tenantId: { kind: "any" }, ownerId: optString(), dueDate: optString(100) })));
  }
  @Get("f120/items") listF120(): Promise<unknown> { return this.run(() => this.content.listF120Items(this.actor())); }
  @Patch("f120/items/:id/transition") transitionF120(
    @Param("id") id: string, @Body() raw: unknown,
  ): Promise<unknown> { const b = this.v<{ to: never; evidenceNote?: string; blockedReason?: string; ownerId?: string; expectedVersion?: number }>(raw, { to: reqString(50), evidenceNote: optString(2000), blockedReason: optString(2000), ownerId: optString(), expectedVersion: { kind: "number", integer: true, min: 0 } });
    return this.write(() => this.content.transitionF120Item(this.actor(), id, b.to, b)); }
  @Get("f120/summary") f120Summary(): Promise<unknown> { return this.run(() => this.content.f120Summary(this.actor())); }
}
