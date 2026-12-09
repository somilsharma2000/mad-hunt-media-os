// R27-B proof: R26 pure logic is called from src wiring adapters.
// Fake data port only; no provider/sender => NOT_CONNECTED/SETUP_PENDING,
// never settled/sent/blocked. Lease fencing blocks a second holder.
import { PureLogicService } from "../src/wiring/pure-logic.service";
import { PureLogicController } from "../src/wiring/pure-logic.controller";
import { WiringJobs } from "../src/wiring/wiring-jobs";
import type { WiringDataPort } from "../src/wiring/wiring-data";
import { WorkerLeaseManager } from "../src/jobs/worker-lease";
import { tenantContextStorage } from "../src/tenancy/tenant-context";

const NOW = new Date("2026-12-09T04:30:00Z"); // 10:00 IST
const fakeData = (over: Partial<WiringDataPort> = {}): WiringDataPort => ({
  recordedPayments: async () => [
    { providerPaymentId: "pay_ok", invoiceId: "i1", tenantId: "t1", amountPaise: 100, currency: "INR", status: "CAPTURED" },
  ],
  retainer: async () => ({
    retainer: { id: "r1", tenantId: "t1", amountPaise: 100000, billingCycle: "MONTHLY",
      status: "ACTIVE", startDate: "2026-11-01T00:00:00Z",
      nextInvoiceAt: "2026-11-01T00:00:00Z", endDate: null },
    invoices: [{ retainerId: "r1", periodKey: "r1:2026-11-01", status: "SENT",
      totalPaise: 100000, dueDate: "2026-11-01T00:00:00Z" }],
  }),
  activeRetainers: async () => [],
  costs: async () => [{ tenantId: "t1", amountPaise: 40000, incurredAt: "2026-11-15T00:00:00Z" }],
  dunningInvoices: async () => [
    { id: "inv1", tenantId: "t1", status: "OVERDUE", dueDate: "2026-12-06T00:00:00Z",
      balancePaise: 50000, sentDunningDays: [] },
    { id: "inv2", tenantId: "t1", status: "DISPUTED", dueDate: "2026-11-01T00:00:00Z",
      balancePaise: 50000, sentDunningDays: [] },
  ],
  recipient: async () => ({
    id: "u1", role: "CLIENT", tenantId: "t1", isActive: true,
    suspendedAt: null, offboardedAt: null, deactivatedAt: null,
    assignedTenantIds: [], preferences: [], existingDedupeKeys: [],
  }),
  competitors: async () => [{
    competitor: { id: "c1", name: "Rival", websiteUrl: null, locationLabel: null,
      internalNotes: "secret strategy", clientVisible: true },
    observations: [{ id: "o1", source: "MANUAL_PUBLIC_PAGE", sourceLabel: "their site",
      observedAt: new Date("2026-12-01T00:00:00Z"), summary: "Offer seen",
      pricePaise: 99900, offerText: null, clientVisible: true, expiresAt: null }],
  }],
  createCompetitorObservation: async () => ({ id: "o2" }),
  claims: async () => [],
  claim: async () => ({
    id: "cl1", tenantId: "t1", claimType: "PRICE_OFFER", claimText: "50% off",
    evidenceUrl: null, evidenceNote: null, disclaimer: null, validFrom: null,
    expiresAt: new Date("2027-01-01T00:00:00Z"), makerId: "m1",
    ownerId: null, secondReviewerId: null, status: "DRAFT",
  }),
  createClaim: async () => ({ id: "cl2", status: "DRAFT" }),
  userExists: async () => true,
  connections: async () => [],
  latestReconciliationRun: async () => null,
  ...over,
});
const svc = (over: Partial<WiringDataPort> = {}, ports = {}) =>
  new PureLogicService({ data: fakeData(over), now: () => NOW, ...ports });

describe("R27-B money wiring", () => {
  it("reconciliation without provider = NOT_CONNECTED, zero flags, settles 0", async () => {
    const r = await svc().reconciliationRun("2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z");
    expect(r).toMatchObject({ state: "NOT_CONNECTED", status: "PROVIDER_UNAVAILABLE",
      flags: [], settledByThisRun: 0 });
  });
  it("reconciliation with injected provider flags unrecorded, still settles 0", async () => {
    const r = await svc({}, { settlementProvider: {
      listSettlements: async () => ({ rows: [
        { providerPaymentId: "pay_ok", amountPaise: 100, currency: "INR", status: "captured" },
        { providerPaymentId: "pay_lost", amountPaise: 200, currency: "INR", status: "captured" },
      ] }),
    } }).reconciliationRun("2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z");
    expect(r).toMatchObject({ state: "RAN", matched: 1, settledByThisRun: 0 });
    expect("flags" in r && r.flags[0]).toMatchObject({ kind: "SETTLED_UNRECORDED",
      action: "HUMAN_REVIEW_NEVER_AUTO_SETTLE" });
  });
  it("DB unreadable => setup-pending result, not a clean matched lie", async () => {
    const r = await svc({ recordedPayments: async () => { throw new Error("DATABASE_NOT_CONFIGURED"); } })
      .reconciliationRun("2026-12-01T00:00:00Z", "2026-12-08T00:00:00Z");
    expect(r).toMatchObject({ state: "NOT_CONNECTED", flags: [], settledByThisRun: 0 });
    expect("error" in r && r.error).toMatch(/SETUP_PENDING/);
  });
  it("retainer catch-up plans only the un-invoiced period, creates 0", async () => {
    const r = await svc().retainerCatchUpPlan("r1");
    expect(r.plans.map((p) => p.periodKey)).toEqual(["r1:2026-12-01"]);
    expect(r.skippedExisting).toEqual(["r1:2026-11-01"]);
    expect(r.invoicesCreated).toBe(0);
  });
  it("retainer economics derives margin, hours unknown not 0", async () => {
    const r = await svc().retainerEconomics("r1", "2026-11-01T00:00:00Z", "2026-11-30T00:00:00Z");
    expect(r).toMatchObject({ invoicedPaise: 100000, costPaise: 40000,
      marginPaise: 60000, contractedHours: null });
  });
  it("dunning without sender = SETUP_PENDING, disputed frozen, nothing blocked", async () => {
    const plan = await svc().dunningPlan();
    expect(plan.senderState).toBe("NOT_CONNECTED");
    expect(plan.outcomes[0]).toMatchObject({ action: "SETUP_PENDING" });
    expect(plan.outcomes[1]).toMatchObject({ action: "SKIP" });
    const run = await svc().dunningRun();
    expect(run).toMatchObject({ state: "NOT_CONNECTED", sent: [], workPausedOrBlocked: 0 });
  });
  it("lease: live holder blocks second run; fenced holder result discarded", async () => {
    let t = 1_000_000;
    const leases = new WorkerLeaseManager(() => t, 30_000);
    const s = svc({}, { leases, workerId: "w1" });
    const held = leases.claim("dunning", "other-worker");
    expect(held).not.toBeNull();
    expect(await s.dunningRun()).toMatchObject({ state: "LEASE_HELD", sent: [] });
    t += 31_000; // expiry: reclaimable, fencing token advances
    const reclaimed = await s.runLeased("dunning", async () => "done");
    expect(reclaimed).toMatchObject({ ran: true, result: "done" });
    expect(reclaimed.ran && reclaimed.fencingToken).toBeGreaterThan(held!.fencingToken);
  });
});

describe("R27-B taxonomy / craft / KPI / revenue wiring", () => {
  it("taxonomy: IN_APP records, EMAIL setup-pending, cross-tenant suppressed", async () => {
    const ok = await svc().taxonomyDecision({ category: "INVOICE_DUE", subjectId: "inv1",
      recipientId: "u1", eventTenantId: "t1", channels: ["IN_APP", "EMAIL"] });
    expect(ok.decisions.map((d) => d.action)).toEqual(["RECORD_IN_APP", "SETUP_PENDING"]);
    expect(ok.sentByThisCall).toBe(0);
    const cross = await svc().taxonomyDecision({ category: "INVOICE_DUE", subjectId: "inv1",
      recipientId: "u1", eventTenantId: "other-tenant", channels: ["IN_APP"] });
    expect(cross.decisions[0].action).toBe("SUPPRESS_PERMISSION");
  });
  it("competitor client projection strips internalNotes; scraped source rejected", async () => {
    const proj = await svc().competitorClientProjection("t1");
    expect(JSON.stringify(proj)).not.toMatch(/secret strategy|internalNotes/);
    expect(proj.competitors[0].observations[0].label).toMatch(/Manual observation/);
    const bad = svc().competitorValidate({ tenantId: "t1", competitorId: "c1",
      source: "SCRAPED", sourceLabel: "x", observedAt: NOW, summary: "s",
      estimatedTraffic: 1000 });
    expect(bad.valid).toBe(false);
    expect(bad.persisted).toBe(false);
    await expect(svc().competitorCreateObservation({ tenantId: "t1", competitorId: "c1",
      source: "SCRAPED", sourceLabel: "x", observedAt: NOW, summary: "s" }, "u9"))
      .rejects.toMatchObject({ code: "validation" });
  });
  it("claims: gate blocks approve-check; create stays DRAFT, never approved", async () => {
    const check = await svc().claimApproveCheck("t1", "cl1");
    expect(check).toMatchObject({ canApprove: false, approvedByThisCall: false });
    expect(check.gateProblems.join()).toMatch(/evidence|disclaimer|second reviewer/);
    const created = await svc().claimCreate({ tenantId: "t1", claimType: "GENERAL",
      claimText: "Open daily", expiresAt: new Date("2027-01-01T00:00:00Z"), makerId: "m1" });
    expect(created).toMatchObject({ status: "DRAFT", persisted: true });
  });
  it("KPI validate rejects unlabelled/mixed, templates carry required source", () => {
    expect(svc().kpiTemplates("GYM_FITNESS")).toMatchObject({ niche: "GYM_FITNESS" });
    const bad = svc().kpiValidate([{ niche: "GYM_FITNESS", slot: "memberships_sold" }]);
    expect(bad.valid).toBe(false);
    expect(bad.persisted).toBe(false);
    const good = svc().kpiValidate([{ niche: "GYM_FITNESS", slot: "memberships_sold",
      sourceKind: "CLIENT_REPORTED_AGGREGATE", sourceLabel: "client monthly aggregate",
      cohortLabel: "Nov trials" }]);
    expect(good.valid).toBe(true);
  });
  it("revenue-truth: status NOT_CONNECTED, sync stub, evaluate invents no numbers", async () => {
    const status = await svc().revenueTruthStatus("t1");
    expect(status.connections).toHaveLength(6);
    expect(status.connections.every((c) => c.connectionState === "NOT_CONNECTED"
      && c.adapterState === "NOT_CONNECTED")).toBe(true);
    expect(svc().revenueTruthSync("STORE_ORDERS")).toMatchObject(
      { status: "NOT_CONNECTED", synced: false, recordsSynced: 0 });
    const ev = await svc().revenueTruthEvaluate({ tenantId: "t1", kind: "STORE_VS_ADS",
      leftType: "STORE_ORDERS", rightType: "INSTAGRAM" });
    expect(ev).toMatchObject({ status: "NOT_CONNECTED", variancePct: null });
  });
});

describe("R27-B controller + jobs adapters", () => {
  const ctx = { userId: "sa1", keycloakId: "k1", role: "SUPER_ADMIN" as const,
    tenantId: null, accessibleTenantIds: null };
  it("routes validate DTOs (unknown field = 400) and call the service", async () => {
    const ctl = new PureLogicController(svc());
    await tenantContextStorage.run(ctx, async () => {
      await expect(ctl.reconciliationRun(
        { windowFrom: "2026-12-01T00:00:00Z", windowTo: "2026-12-08T00:00:00Z", amountPaise: 1 }))
        .rejects.toMatchObject({ status: 400 });
      const r = await ctl.reconciliationRun(
        { windowFrom: "2026-12-01T00:00:00Z", windowTo: "2026-12-08T00:00:00Z" });
      expect(r).toMatchObject({ state: "NOT_CONNECTED", settledByThisRun: 0 });
      // R27-G dedupe: competitor/claims/KPI HTTP routes retired here;
      // CraftModule is the single canonical owner. Service adapters stay.
      const retired = ctl as unknown as Record<string, unknown>;
      for (const m of ["kpiValidate", "kpiTemplates", "competitorList",
        "competitorCreate", "claimList", "claimCreate", "claimApproveCheck"])
        expect(retired[m]).toBeUndefined();
      expect(svc().kpiValidate([{ niche: "ECOMMERCE", slot: "orders",
        sourceKind: "STORE", sourceLabel: "store export" }]).valid).toBe(true);
    });
  });
  it("cron adapters run lease-guarded and never throw on setup-pending", async () => {
    const jobs = new WiringJobs(svc());
    await jobs.reconciliationDaily(NOW);
    await jobs.dunningDaily();
  });
});
