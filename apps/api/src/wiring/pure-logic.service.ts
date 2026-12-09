// R27-B thin adapters wiring R26 pure logic into callable services.
// Every method calls the pure module; none re-implements its law.
// Honesty rules enforced here:
//  - no settlement provider / no dunning sender / no outbound provider is
//    connected by default => NOT_CONNECTED / SETUP_PENDING, never "sent",
//    never settled, never auto-blocked/paused;
//  - money inputs come from the DB data port only, never from a request
//    body (a caller-supplied amount is not money truth);
//  - draft validation (claims/competitor/KPI) persists nothing and says so;
//  - jobs run under WorkerLeaseManager fencing (in-process semantics only;
//    multi-instance safety still needs the DB/Valkey lease — see report).
import { Injectable } from "@nestjs/common";
import type { NotificationCategory, NotificationChannel } from "@agency-os/shared";
import {
  runReconciliationJob, type ReconciliationResult, type SettlementProvider,
} from "../finance/reconciliation";
import { planRetainerCatchUp, retainerEconomics } from "../finance/retainer-economics";
import {
  executeDunningPlan, planDunning, type DunningOutcome,
} from "../jobs/dunning-runner";
import { WorkerLeaseManager } from "../jobs/worker-lease";
import { CATEGORY_TIER, decideDelivery, tierOf } from "../notifications/taxonomy";
import type { Audience } from "../notifications/routing";
import { isReachableUser } from "../notifications/recipients";
import {
  competitorObservationProblems, projectCompetitorForClient,
  type CompetitorObservationInput,
} from "../craft/competitor";
import {
  canApproveClaim, claimGateProblems, effectiveClaimStatus, type ClaimInput,
} from "../craft/claims";
import {
  NICHE_KPI_TEMPLATES, kpiReportSetProblems, type KpiEntry, type KpiNiche,
} from "../craft/niche-kpi";
import {
  REVENUE_TRUTH_ADAPTERS, REVENUE_TRUTH_CONNECTION_TYPES, evaluateReconciliation,
  type ReconciliationInput, type RevenueTruthConnectionType,
} from "../integrations/revenue-truth";
import { forbidden, mapInfraError, notFoundOpaque, validation } from "../domain/errors";
import { DbInvoiceService, type MoneyActor } from "../finance/db-invoice.service";
import { PrismaWiringData, type WiringDataPort } from "./wiring-data";

export interface WiringPorts {
  data?: WiringDataPort;
  /** Real Razorpay settlement list adapter; null until Super Admin connects. */
  settlementProvider?: SettlementProvider | null;
  /** Real email/WhatsApp sender; null until a provider is connected. */
  dunningSender?: ((o: Extract<DunningOutcome, { action: "SEND_REMINDER" }>) => Promise<void>) | null;
  leases?: WorkerLeaseManager;
  /** R37-C (C-09): invoice generator port; default DbInvoiceService. */
  invoiceGenerator?: Pick<DbInvoiceService, "generateRetainerInvoice">;
  now?: () => Date;
  workerId?: string;
}

const SETUP = "SETUP_PENDING" as const;

@Injectable()
export class PureLogicService {
  private readonly data: WiringDataPort;
  private readonly settlementProvider: SettlementProvider | null;
  private readonly dunningSender: WiringPorts["dunningSender"];
  readonly leases: WorkerLeaseManager;
  private readonly invoiceGenerator: Pick<DbInvoiceService, "generateRetainerInvoice">;
  private readonly now: () => Date;
  private readonly workerId: string;

  constructor(ports: WiringPorts = {}) {
    this.data = ports.data ?? new PrismaWiringData();
    this.settlementProvider = ports.settlementProvider ?? null;
    this.dunningSender = ports.dunningSender ?? null;
    this.leases = ports.leases ?? new WorkerLeaseManager();
    this.invoiceGenerator = ports.invoiceGenerator ?? new DbInvoiceService();
    this.now = ports.now ?? (() => new Date());
    this.workerId = ports.workerId ?? `wiring-${process.pid}`;
  }

  /** Lease+fencing wrapper: a live holder blocks (job does NOT run), a
   *  heartbeat keeps long runs owned, and a holder fenced out mid-run has
   *  its result discarded instead of applied. */
  async runLeased<T>(jobId: string, work: (fencingToken: number) => Promise<T>):
    Promise<{ ran: true; fencingToken: number; result: T }
      | { ran: false; reason: "LEASE_HELD" | "FENCED_OUT"; fencingToken?: number }> {
    const lease = this.leases.claim(jobId, this.workerId);
    if (!lease) return { ran: false, reason: "LEASE_HELD" };
    const heartbeat = setInterval(
      () => this.leases.heartbeat(jobId, this.workerId, lease.fencingToken), 10_000);
    heartbeat.unref?.();
    try {
      const result = await work(lease.fencingToken);
      if (!this.leases.isCurrent(jobId, this.workerId, lease.fencingToken)) {
        return { ran: false, reason: "FENCED_OUT", fencingToken: lease.fencingToken };
      }
      return { ran: true, fencingToken: lease.fencingToken, result };
    } finally {
      clearInterval(heartbeat);
      this.leases.release(jobId, this.workerId, lease.fencingToken);
    }
  }

  private async db<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn(); } catch (e) { throw mapInfraError(e); }
  }

  // --- Reconciliation (finance/reconciliation.ts) -------------------------
  async reconciliationRun(windowFrom: string, windowTo: string) {
    if (Number.isNaN(Date.parse(windowFrom)) || Number.isNaN(Date.parse(windowTo))
      || Date.parse(windowFrom) > Date.parse(windowTo)) {
      throw validation("windowFrom/windowTo must be ISO dates with from <= to", "WINDOW");
    }
    const leased = await this.runLeased("reconciliation", async (): Promise<ReconciliationResult> => {
      let recorded;
      try {
        recorded = await this.data.recordedPayments(windowFrom, windowTo);
      } catch (e) {
        // DB absent + provider absent: say both, flag nothing, settle nothing.
        return {
          status: "PROVIDER_UNAVAILABLE", flags: [], matched: 0, providerRows: 0,
          recordedRows: 0, windowFrom, windowTo, settledByThisRun: 0,
          error: `${SETUP}: recorded payments unreadable (${e instanceof Error ? e.message : String(e)}); reconciliation did not run and proves nothing.`,
        };
      }
      return runReconciliationJob({
        provider: this.settlementProvider, recorded, windowFrom, windowTo,
      });
    });
    if (!leased.ran) {
      return { state: leased.reason, settledByThisRun: 0 as const,
        note: "Another worker holds the reconciliation lease; this run did not execute." };
    }
    return {
      state: leased.result.status === "PROVIDER_UNAVAILABLE" ? "NOT_CONNECTED" : "RAN",
      fencingToken: leased.fencingToken, ...leased.result,
    };
  }

  // --- Retainer (finance/retainer-economics.ts) ---------------------------
  async retainerCatchUpPlan(retainerId: string) {
    const found = await this.db(() => this.data.retainer(retainerId));
    if (!found) throw notFoundOpaque();
    const plan = planRetainerCatchUp({
      retainer: found.retainer, existingInvoices: found.invoices, now: this.now(),
    });
    // Planning only: invoice creation stays with the finance service in its
    // own transaction (sequence allocation + idempotencyKey per plan).
    return { retainerId, tenantId: found.retainer.tenantId, ...plan, invoicesCreated: 0 };
  }

  /** R28-B catch-up scan (cron): plan missed periods for ALL active
   *  retainers under lease. Plan-only — invoicesCreated stays 0;
   *  generation remains the per-retainer finance route
   *  (POST /workflows/clients/:tenantId/retainers/:id/invoices) in its
   *  own transaction with the plan idempotencyKey. DB absent =>
   *  NOT_CONNECTED, nothing planned, nothing created. */
  async retainerCatchUpScan() {
    const leased = await this.runLeased("retainer-catch-up", async () => {
      let rows;
      try {
        rows = await this.data.activeRetainers();
      } catch (e) {
        return { state: "NOT_CONNECTED" as const, retainersScanned: 0,
          plans: [] as { retainerId: string; tenantId: string; periodKey: string;
            idempotencyKey: string; amountPaise: number }[],
          truncatedRetainerIds: [] as string[], invoicesCreated: 0 as const,
          error: `${SETUP}: active retainers unreadable (${e instanceof Error ? e.message : String(e)}); scan did not run.` };
      }
      const plans: { retainerId: string; tenantId: string; periodKey: string;
        idempotencyKey: string; amountPaise: number }[] = [];
      const truncatedRetainerIds: string[] = [];
      for (const { retainer, invoices } of rows) {
        const plan = planRetainerCatchUp({
          retainer, existingInvoices: invoices, now: this.now(),
        });
        if (plan.truncated) truncatedRetainerIds.push(retainer.id);
        for (const pl of plan.plans) plans.push({
          retainerId: retainer.id, tenantId: retainer.tenantId,
          periodKey: pl.periodKey, idempotencyKey: pl.idempotencyKey,
          amountPaise: pl.amountPaise,
        });
      }
      return { state: "RAN" as const, retainersScanned: rows.length,
        plans, truncatedRetainerIds, invoicesCreated: 0 as const };
    });
    if (!leased.ran) {
      return { state: leased.reason, retainersScanned: 0, plans: [],
        truncatedRetainerIds: [], invoicesCreated: 0 as const,
        note: "Another worker holds the retainer catch-up lease; this scan did not execute." };
    }
    return { fencingToken: leased.fencingToken, ...leased.result,
      note: "Plan only; no invoice was created by this scan." };
  }

  /** R37-C (C-09): execute the catch-up plan for ONE retainer.
   *  SA-only (money write, enforced here not just at the route).
   *  Each period generates through DbInvoiceService in its own tx
   *  with the planner's idempotency key, oldest first; dueDate is
   *  7 days after generation (catch-up invoices are not backdated
   *  into instant overdue). Stops at the first failure and reports
   *  created/failed/remaining honestly — a re-run re-plans and
   *  resumes, invoiced periods are skipped by the planner. */
  async retainerCatchUpExecute(actor: MoneyActor, retainerId: string) {
    if (actor?.role !== "SUPER_ADMIN")
      throw forbidden("Retainer catch-up execution is a Super Admin money write");
    const leased = await this.runLeased(`retainer-catch-up:${retainerId}`, async () => {
      const found = await this.db(() => this.data.retainer(retainerId));
      if (!found) throw notFoundOpaque();
      const plan = planRetainerCatchUp({
        retainer: found.retainer, existingInvoices: found.invoices, now: this.now(),
      });
      const created: { periodKey: string; invoiceId: string }[] = [];
      const dueDate = new Date(this.now().getTime() + 7 * 86_400_000).toISOString();
      for (const pl of plan.plans) {
        try {
          const invoice = await this.invoiceGenerator.generateRetainerInvoice(
            actor, found.retainer.tenantId, retainerId,
            { periodKey: pl.periodKey, dueDate });
          created.push({ periodKey: pl.periodKey, invoiceId: invoice.id });
        } catch (e) {
          return {
            state: "PARTIAL" as const, retainerId, tenantId: found.retainer.tenantId,
            created, invoicesCreated: created.length,
            failedPeriodKey: pl.periodKey,
            remainingPeriodKeys: plan.plans.slice(created.length + 1).map((x) => x.periodKey),
            truncated: plan.truncated,
            error: e instanceof Error ? e.message : String(e),
            note: "Stopped at first failure; re-run resumes (invoiced periods are skipped).",
          };
        }
      }
      return {
        state: "RAN" as const, retainerId, tenantId: found.retainer.tenantId,
        created, invoicesCreated: created.length,
        skippedExisting: plan.skippedExisting, truncated: plan.truncated,
        ...(plan.reason ? { reason: plan.reason } : {}),
      };
    });
    if (!leased.ran)
      return { state: leased.reason, retainerId, created: [], invoicesCreated: 0,
        note: "Another worker holds this retainer's catch-up lease; nothing was generated." };
    return { fencingToken: leased.fencingToken, ...leased.result };
  }

  async retainerEconomics(retainerId: string, periodFrom: string, periodTo: string) {
    if (Number.isNaN(Date.parse(periodFrom)) || Number.isNaN(Date.parse(periodTo))
      || Date.parse(periodFrom) > Date.parse(periodTo)) {
      throw validation("periodFrom/periodTo must be ISO dates with from <= to", "WINDOW");
    }
    const found = await this.db(() => this.data.retainer(retainerId));
    if (!found) throw notFoundOpaque();
    const costs = await this.db(() => this.data.costs(found.retainer.tenantId, periodFrom, periodTo));
    return retainerEconomics({
      retainer: found.retainer, invoices: found.invoices, costs,
      periodFrom, periodTo, now: this.now(),
    });
  }

  // --- Dunning (jobs/dunning-runner.ts) -----------------------------------
  async dunningPlan() {
    const invoices = await this.db(() => this.data.dunningInvoices(this.now()));
    const outcomes = planDunning({
      invoices, now: this.now(), senderConnected: Boolean(this.dunningSender),
    });
    return {
      senderState: this.dunningSender ? "CONNECTED" : "NOT_CONNECTED",
      outcomes, sentByThisCall: 0, workPausedOrBlocked: 0,
      note: "Plan only. Day 14/30 create human-approval tasks; nothing is paused, blocked or sent by planning.",
    };
  }

  async dunningRun() {
    const leased = await this.runLeased("dunning", async (fencingToken) => {
      const invoices = await this.data.dunningInvoices(this.now());
      const outcomes = planDunning({
        invoices, now: this.now(), senderConnected: Boolean(this.dunningSender),
      });
      // Fencing is rechecked inside the sender: a fenced-out holder's send
      // throws and is recorded failed, never sent.
      const guardedSender = this.dunningSender
        ? async (o: Extract<DunningOutcome, { action: "SEND_REMINDER" }>) => {
            if (!this.leases.isCurrent("dunning", this.workerId, fencingToken)) {
              throw new Error("FENCED_OUT: lease lost before send; reminder not sent.");
            }
            await this.dunningSender!(o);
          }
        : null;
      const execution = await executeDunningPlan(outcomes, guardedSender);
      return { outcomes, execution };
    });
    if (!leased.ran) {
      return { state: leased.reason, sent: [] as string[],
        note: "Another worker holds the dunning lease; this run did not execute." };
    }
    return {
      state: this.dunningSender ? "RAN" : "NOT_CONNECTED",
      fencingToken: leased.fencingToken,
      outcomes: leased.result.outcomes,
      sent: leased.result.execution.sent,
      failed: leased.result.execution.failed,
      notSent: leased.result.execution.notSent,
      workPausedOrBlocked: 0,
      note: this.dunningSender
        ? "Only SEND_REMINDER outcomes were attempted; DunningEvent persistence is the sender owner's transaction."
        : `${SETUP}: no email/WhatsApp sender connected; reminders were NOT sent and not recorded as sent.`,
    };
  }

  // --- Notification taxonomy (notifications/taxonomy.ts) ------------------
  taxonomyTiers() {
    return { tiers: CATEGORY_TIER, outboundProviders: "NOT_CONNECTED" as const,
      note: "EMAIL/WHATSAPP decisions are SETUP_PENDING until a provider is connected; IN_APP is the record." };
  }

  async taxonomyDecision(input: {
    category: NotificationCategory; subjectId: string; recipientId: string;
    eventTenantId: string | null; channels: NotificationChannel[];
    clientTimeZone?: string;
  }) {
    const now = this.now();
    const recipient = await this.db(() =>
      this.data.recipient(input.recipientId, input.category, input.subjectId, now));
    const audience: Audience = recipient && recipient.role === "CLIENT" ? "CLIENT"
      : recipient && ["SUPER_ADMIN", "ADMIN", "ACCOUNT_MANAGER", "TEAM"].includes(recipient.role)
        ? (recipient.role as Audience) : "TEAM";
    const permitted = Boolean(recipient) && isReachableUser(recipient!) && (
      recipient!.role === "SUPER_ADMIN"
      || (recipient!.role === "CLIENT"
        ? input.eventTenantId !== null && recipient!.tenantId === input.eventTenantId
        : input.eventTenantId !== null
          && recipient!.assignedTenantIds.includes(input.eventTenantId)));
    const decisions = decideDelivery({
      category: input.category, subjectId: input.subjectId,
      recipientId: input.recipientId,
      recipientTenantId: recipient?.tenantId ?? null,
      eventTenantId: input.eventTenantId, audience,
      channels: input.channels, now, clientTimeZone: input.clientTimeZone,
      permissionRecheck: () => permitted,
      preferenceEnabled: (channel) => {
        const pref = recipient?.preferences.find(
          (p) => p.category === input.category && p.channel === channel);
        return pref ? pref.enabled : true;
      },
      existingDedupeKeys: new Set(recipient?.existingDedupeKeys ?? []),
      connectedProviders: {}, // none connected: outbound = SETUP_PENDING
    });
    return {
      tier: tierOf(input.category), recipientFound: Boolean(recipient),
      decisions: decisions.map((d) => ({ ...d, deliverAt: d.deliverAt?.toISOString() ?? null })),
      sentByThisCall: 0,
      note: "Decision only; nothing was delivered or recorded by this call.",
    };
  }

  // --- Competitor (craft/competitor.ts) -----------------------------------
  async competitorList(tenantId: string) {
    const rows = await this.db(() => this.data.competitors(tenantId));
    return { tenantId, competitors: rows.map(({ competitor, observations }) => ({
      id: competitor.id, name: competitor.name, websiteUrl: competitor.websiteUrl ?? null,
      locationLabel: competitor.locationLabel ?? null,
      internalNotes: competitor.internalNotes ?? null, // staff surface only (route roles)
      clientVisible: competitor.clientVisible,
      observations: observations.map((o) => ({
        id: o.id, source: o.source, sourceLabel: o.sourceLabel,
        observedAt: o.observedAt.toISOString(), summary: o.summary,
        pricePaise: o.pricePaise ?? null, offerText: o.offerText ?? null,
        clientVisible: o.clientVisible,
        expiresAt: o.expiresAt?.toISOString() ?? null,
      })),
    })) };
  }

  async competitorClientProjection(tenantId: string) {
    const rows = await this.db(() => this.data.competitors(tenantId));
    const now = this.now();
    return { tenantId, competitors: rows
      .map(({ competitor, observations }) =>
        projectCompetitorForClient(competitor, observations, now))
      .filter((p) => p !== null) };
  }

  competitorValidate(obs: CompetitorObservationInput) {
    const problems = competitorObservationProblems(obs, this.now());
    return { valid: problems.length === 0, problems, persisted: false };
  }

  async competitorCreateObservation(obs: CompetitorObservationInput, observedById: string) {
    const problems = competitorObservationProblems(obs, this.now());
    if (problems.length) throw validation(problems.join("; "), "COMPETITOR_GATE");
    const created = await this.db(() => this.data.createCompetitorObservation({
      tenantId: obs.tenantId, competitorId: obs.competitorId, source: obs.source,
      sourceLabel: obs.sourceLabel, observedAt: obs.observedAt, summary: obs.summary,
      pricePaise: obs.pricePaise ?? null, offerText: obs.offerText ?? null,
      clientVisible: obs.clientVisible ?? false, expiresAt: obs.expiresAt ?? null,
      observedById,
    }));
    if (!created) throw notFoundOpaque();
    return { id: created.id, persisted: true };
  }

  // --- Claims (craft/claims.ts) -------------------------------------------
  claimValidate(claim: ClaimInput) {
    const problems = claimGateProblems(claim, this.now());
    return { valid: problems.length === 0, problems, persisted: false,
      canApprove: canApproveClaim(claim, this.now()) };
  }

  async claimList(tenantId: string) {
    const rows = await this.db(() => this.data.claims(tenantId));
    const now = this.now();
    return { tenantId, claims: rows.map((c) => ({
      id: c.id, claimType: c.claimType, claimText: c.claimText,
      status: c.status, effectiveStatus: effectiveClaimStatus(c, now),
      expiresAt: c.expiresAt.toISOString(), makerId: c.makerId,
      secondReviewerId: c.secondReviewerId ?? null,
      gateProblems: claimGateProblems(c, now),
    })) };
  }

  async claimCreate(claim: ClaimInput) {
    // A draft may be incomplete (that is what DRAFT means), but identifiable
    // data / missing tenant+text+expiry never persist. Approval is NOT done
    // here: canApprove is reported, the transition stays a human workflow.
    const problems = claimGateProblems(claim, this.now());
    const fatal = problems.filter((p) =>
      /tenantId|claimText|makerId|expiresAt is required|identifiable|PHI|patient|student|member/i.test(p));
    if (fatal.length) throw validation(fatal.join("; "), "CLAIM_GATE");
    if (claim.secondReviewerId
      && !(await this.db(() => this.data.userExists(claim.secondReviewerId!)))) {
      throw validation("secondReviewerId does not name an existing user", "CLAIM_GATE");
    }
    const created = await this.db(() => this.data.createClaim(claim));
    return { ...created, persisted: true, gateProblems: problems,
      canApprove: problems.length === 0 };
  }

  async claimApproveCheck(tenantId: string, claimId: string) {
    const claim = await this.db(() => this.data.claim(tenantId, claimId));
    if (!claim) throw notFoundOpaque();
    const now = this.now();
    return {
      id: claim.id, status: claim.status,
      effectiveStatus: effectiveClaimStatus(claim, now),
      canApprove: canApproveClaim(claim, now),
      gateProblems: claimGateProblems(claim, now),
      approvedByThisCall: false,
      note: "Gate check only; approval transition is a separate human workflow.",
    };
  }

  // --- Niche KPI (craft/niche-kpi.ts) -------------------------------------
  kpiTemplates(niche?: KpiNiche) {
    return niche
      ? { niche, slots: NICHE_KPI_TEMPLATES[niche] }
      : { templates: NICHE_KPI_TEMPLATES };
  }

  kpiValidate(entries: KpiEntry[]) {
    const problems = kpiReportSetProblems(entries);
    return { valid: problems.length === 0, problems, persisted: false,
      note: "Validation only; KPI values are not stored by this adapter (no KPI entry table wired)." };
  }

  // --- Revenue truth (integrations/revenue-truth.ts) ----------------------
  async revenueTruthStatus(tenantId: string) {
    const rows = await this.db(() => this.data.connections(tenantId));
    const byType = new Map(rows.map((r) => [r.type, r]));
    return { tenantId, connections: REVENUE_TRUTH_CONNECTION_TYPES.map((c) => ({
      type: c.type, label: c.label, truthFor: c.truthFor,
      connectionState: byType.get(c.type)?.state ?? "NOT_CONNECTED",
      lastSyncAt: byType.get(c.type)?.lastSyncAt?.toISOString() ?? null,
      adapterState: REVENUE_TRUTH_ADAPTERS[c.type].state,
    })) };
  }

  revenueTruthSync(type: RevenueTruthConnectionType) {
    // Honest stub result from the pure registry; no platform call is made.
    return { type, ...REVENUE_TRUTH_ADAPTERS[type].sync() };
  }

  async revenueTruthEvaluate(input: {
    tenantId: string; kind: ReconciliationInput["kind"];
    leftType: RevenueTruthConnectionType; rightType: RevenueTruthConnectionType;
  }) {
    const [rows, run] = await Promise.all([
      this.db(() => this.data.connections(input.tenantId)),
      this.db(() => this.data.latestReconciliationRun(input.tenantId, input.kind)),
    ]);
    const connected = (t: string) =>
      rows.some((r) => r.type === t && r.state === "CONNECTED");
    const result = evaluateReconciliation({
      kind: input.kind,
      leftConnected: connected(input.leftType),
      rightConnected: connected(input.rightType),
      leftValuePaise: run?.leftValuePaise ?? null,
      rightValuePaise: run?.rightValuePaise ?? null,
      thresholdPct: run?.thresholdPct,
    });
    return { tenantId: input.tenantId, kind: input.kind,
      leftType: input.leftType, rightType: input.rightType, ...result,
      valuesSource: run ? "latest ReconciliationRun row" : "none — no run row, no numbers invented" };
  }
}
