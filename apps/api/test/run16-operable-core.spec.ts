// Run16 Worker E — operable core local workflows. DUMMY fixtures only:
// no real brand carries money/metrics/contacts here; roster-style client is
// setup-pending with an empty checklist.
import { LifecycleStore } from "../src/crm/lifecycle";
import { F120Tracker } from "../src/domain/f120-tracker";
import { MetricStore, ReportStore } from "../src/domain/report-metric-store";
import { FinanceStore, advanceBillingDate } from "../src/finance/operable-finance";
import { ApprovalSequenceStore } from "../src/projects/approval-sequence";
import { NotificationOutbox } from "../src/notifications/outbox";

const SA = { id: "sa-1", role: "SUPER_ADMIN" as const };
const ADMIN = { id: "admin-1", role: "ADMIN" as const };
const AM = { id: "am-1", role: "ACCOUNT_MANAGER" as const, assignedTenantIds: ["client-a"] };
const TEAM = { id: "team-1", role: "TEAM" as const };
const CLIENT_A = { id: "client-a-user", role: "CLIENT" as const, tenantId: "client-a" };
const HASH = "a".repeat(64);
const HASH2 = "b".repeat(64);
let clock = new Date("2026-12-09T04:30:00.000Z"); // 10:00 IST
const now = () => new Date(clock.getTime());
const resetClock = () => { clock = new Date("2026-12-09T04:30:00.000Z"); };

describe("F-120 tracker", () => {
  it("empty inventory is UNKNOWN readiness, never 100%", () => {
    const s = new F120Tracker(now).summary(SA);
    expect(s.readiness).toBe("UNKNOWN"); expect(s.readyPct).toBeNull(); expect(s.total).toBe(0);
  });
  it("SA-only: Admin/Team/Client cannot read or write", () => {
    const t = new F120Tracker(now);
    expect(() => t.addItem(ADMIN, { surface: "WABA (dummy)" })).toThrow(/Super Admin only/);
    expect(() => t.summary(TEAM)).toThrow(/Super Admin only/);
  });
  it("flow gates: owner before start, evidence+non-owner to verify, blocked needs reason", () => {
    const t = new F120Tracker(now);
    const item = t.addItem(SA, { surface: "WhatsApp number (dummy)" });
    expect(() => t.transition(SA, item.id, "VERIFIED")).toThrow(/cannot move/);
    t.transition(SA, item.id, "INVENTORIED");
    expect(() => t.transition(SA, item.id, "IN_PROGRESS")).toThrow(/owner is required/);
    t.transition(SA, item.id, "IN_PROGRESS", { ownerId: "owner-1" });
    expect(() => t.transition(SA, item.id, "BLOCKED")).toThrow(/blockedReason/);
    t.transition(SA, item.id, "BLOCKED", { blockedReason: "waiting on founder inventory (dummy)" });
    expect(t.summary(SA).blockedIds).toEqual([item.id]);
    t.transition(SA, item.id, "IN_PROGRESS");
    expect(() => t.transition({ id: "owner-1", role: "SUPER_ADMIN" }, item.id, "VERIFIED", { evidenceNote: "INR billing shown" })).toThrow(/maker != checker/);
    const done = t.transition(SA, item.id, "VERIFIED", { evidenceNote: "INR billing verified (dummy evidence)" });
    expect(done.verifiedById).toBe("sa-1");
    expect(t.summary(SA).readiness).toBe("READY");
  });
  it("N/A needs a reason; overdue/at-risk/unowned are derived", () => {
    const t = new F120Tracker(now);
    const a = t.addItem(SA, { surface: "A (dummy)", dueDate: "2026-12-01T00:00:00.000Z" });
    const b = t.addItem(SA, { surface: "B (dummy)", dueDate: "2026-12-20T00:00:00.000Z", ownerId: "o-1" });
    expect(() => t.transition(SA, b.id, "NOT_APPLICABLE")).toThrow(/evidenceNote/);
    const s = t.summary(SA);
    expect(s.overdueIds).toEqual([a.id]); expect(s.atRiskIds).toEqual([b.id]); expect(s.unownedIds).toEqual([a.id]);
    expect(s.daysToDeadline).toBeGreaterThan(0);
  });
});

describe("Lead -> client lifecycle", () => {
  function signedLead(store: LifecycleStore) {
    const lead = store.createLead(SA, { companyLabel: "Dummy Co", source: "referral (dummy)", niche: "OTHER", ownerId: "am-1" });
    store.moveLead(SA, lead.id, "DISCOVERY");
    const proposal = store.createProposal(SA, lead.id, { title: "Retainer proposal (dummy)", amountPaise: 100000 });
    store.moveLead(SA, lead.id, "PROPOSAL");
    store.transitionProposal(SA, proposal.id, "SENT");
    store.transitionProposal(SA, proposal.id, "ACCEPTED");
    store.moveLead(SA, lead.id, "SIGNED_CONTRACT");
    return lead;
  }
  it("no stage skipping; LOST needs reason; SIGNED_CONTRACT needs accepted proposal", () => {
    const s = new LifecycleStore(now);
    const lead = s.createLead(SA, { companyLabel: "Dummy Co", source: "form", niche: "OTHER" });
    expect(() => s.moveLead(SA, lead.id, "PROPOSAL")).toThrow(/no stage skipping/);
    expect(() => s.moveLead(SA, lead.id, "LOST")).toThrow(/lostReason/);
    s.moveLead(SA, lead.id, "DISCOVERY"); s.moveLead(SA, lead.id, "PROPOSAL");
    expect(() => s.moveLead(SA, lead.id, "SIGNED_CONTRACT")).toThrow(/ACCEPTED proposal/);
  });
  it("conversion is gated on provider signature proof and idempotent (no duplicate tenant)", () => {
    const s = new LifecycleStore(now);
    const lead = signedLead(s);
    expect(() => s.convertToClient(SA, lead.id, {
      clientName: "Dummy Client", accountManagerId: "am-1",
      signatureProof: { provider: "", providerRef: "", verifiedAt: "" },
    })).toThrow(/staff click is not a signature/);
    const dto = {
      clientName: "Dummy Client", accountManagerId: "am-1",
      signatureProof: { provider: "esign-dummy", providerRef: "ref-dummy-1", verifiedAt: clock.toISOString() },
    };
    const client = s.convertToClient(SA, lead.id, dto);
    expect(client.status).toBe("ONBOARDING");
    expect(s.convertToClient(SA, lead.id, dto).id).toBe(client.id);
  });
  it("ACTIVE blocked until onboarding checklist complete; agreementSigned cannot be hand-set", () => {
    const s = new LifecycleStore(now);
    const client = s.convertToClient(SA, signedLead(s).id, {
      clientName: "Dummy Client", accountManagerId: "am-1",
      signatureProof: { provider: "esign-dummy", providerRef: "ref-1", verifiedAt: clock.toISOString() },
    });
    expect(() => s.transitionClient(SA, client.id, "ACTIVE")).toThrow(/missing: contactsSupplied/);
    expect(() => s.updateOnboarding(SA, client.id, { agreementSigned: false })).toThrow(/signature proof/);
    s.updateOnboarding(SA, client.id, { contactsSupplied: true, servicesSupplied: true, taxProfileSupplied: true });
    expect(s.transitionClient(SA, client.id, "ACTIVE").status).toBe("ACTIVE");
    expect(s.transitionClient(SA, client.id, "PAUSED").status).toBe("PAUSED");
  });
  it("setup-pending roster client carries no invented setup; AM sees only own leads", () => {
    const s = new LifecycleStore(now);
    const roster = s.registerSetupPendingClient(SA, { name: "Roster Brand (dummy label)", niche: "OTHER" });
    expect(roster.status).toBe("SETUP_PENDING");
    expect(Object.values(roster.onboarding).every((v) => v === false)).toBe(true);
    expect(() => s.transitionClient(SA, roster.id, "ACTIVE")).toThrow(/cannot move/);
    const mine = s.createLead(AM, { companyLabel: "Mine (dummy)", source: "form", niche: "OTHER" });
    s.createLead(SA, { companyLabel: "Theirs (dummy)", source: "form", niche: "OTHER", ownerId: "am-2" });
    expect(s.listLeads(AM).map((l) => l.id)).toEqual([mine.id]);
    expect(() => s.createLead(TEAM, { companyLabel: "X", source: "f", niche: "OTHER" })).toThrow(/staff-only/);
  });
  it("expired proposal cannot be accepted", () => {
    const s = new LifecycleStore(now);
    const lead = s.createLead(SA, { companyLabel: "Dummy", source: "form", niche: "OTHER" });
    const p = s.createProposal(SA, lead.id, { title: "P (dummy)", validUntil: "2026-12-01T00:00:00.000Z" });
    s.transitionProposal(SA, p.id, "SENT");
    expect(() => s.transitionProposal(SA, p.id, "ACCEPTED")).toThrow(/expired/);
  });
});

describe("Retainer / invoice / payment / cost", () => {
  function activeRetainer(store: FinanceStore) {
    const r = store.createRetainer(SA, { tenantId: "client-a", amountPaise: 10000000, billingCycle: "MONTHLY", startDate: "2026-12-01T00:00:00.000Z" });
    store.transitionRetainer(SA, r.id, "ACTIVE");
    return r;
  }
  it("billing date advance clamps month-end", () => {
    expect(advanceBillingDate("2026-01-31T00:00:00.000Z", "MONTHLY")).toBe("2026-02-28T00:00:00.000Z");
    expect(advanceBillingDate("2026-12-15T00:00:00.000Z", "QUARTERLY")).toBe("2027-03-15T00:00:00.000Z");
  });
  it("retainer invoice generation is idempotent per period; GST split applied", () => {
    const s = new FinanceStore(now);
    const r = activeRetainer(s);
    const a = s.generateRetainerInvoice(SA, r.id, { periodKey: "2026-12", dueDate: "2026-12-15T00:00:00.000Z", interState: false });
    const b = s.generateRetainerInvoice(SA, r.id, { periodKey: "2026-12", dueDate: "2026-12-15T00:00:00.000Z", interState: false });
    expect(b.id).toBe(a.id);
    expect(a.basePaise).toBe(10000000);
    expect(a.cgstPaise + a.sgstPaise).toBe(1800000);
    expect(a.totalPaise).toBe(11800000);
    expect(a.number).toMatch(/^LOCAL-INV-/);
  });
  it("partial -> paid, duplicate provider id replay vs conflict, failed payment inert", () => {
    const s = new FinanceStore(now);
    const inv = s.createInvoice(SA, { tenantId: "client-a", basePaise: 100000, dueDate: "2026-12-20T00:00:00.000Z", interState: true });
    expect(() => s.recordPayment(SA, inv.id, { amountPaise: 100, provider: "manual-dummy" })).toThrow(/DRAFT/);
    s.issueInvoice(SA, inv.id); s.sendInvoice(SA, inv.id);
    const failed = s.recordPayment(SA, inv.id, { amountPaise: inv.totalPaise, provider: "rzp-dummy", providerPaymentId: "pay-fail", status: "FAILED" });
    expect(failed.invoice.status).toBe("SENT");
    const part = s.recordPayment(SA, inv.id, { amountPaise: 50000, provider: "rzp-dummy", providerPaymentId: "pay-1" });
    expect(part.invoice.status).toBe("PARTIALLY_PAID");
    const replay = s.recordPayment(SA, inv.id, { amountPaise: 50000, provider: "rzp-dummy", providerPaymentId: "pay-1" });
    expect(replay.payment.id).toBe(part.payment.id);
    expect(s.balancePaise(SA, inv.id)).toBe(inv.totalPaise - 50000);
    expect(() => s.recordPayment(SA, inv.id, { amountPaise: 999, provider: "rzp-dummy", providerPaymentId: "pay-1" })).toThrow(/different invoice\/amount/);
    const rest = s.recordPayment(SA, inv.id, { amountPaise: inv.totalPaise - 50000 + 1000, provider: "manual-dummy" });
    expect(rest.invoice.status).toBe("PAID"); expect(rest.unallocatedPaise).toBe(1000);
  });
  it("refund reopens balance; void after payment refused; dispute freezes dunning", () => {
    const s = new FinanceStore(now);
    const inv = s.createInvoice(SA, { tenantId: "client-a", basePaise: 100000, dueDate: "2026-12-20T00:00:00.000Z", interState: false });
    s.issueInvoice(SA, inv.id); s.sendInvoice(SA, inv.id);
    const { payment } = s.recordPayment(SA, inv.id, { amountPaise: inv.totalPaise, provider: "manual-dummy" });
    expect(() => s.voidInvoice(SA, inv.id, "mistake (dummy)")).toThrow(/cannot be voided/);
    s.refundPayment(SA, payment.id, 10000);
    expect(s.getInvoice(SA, inv.id).status).toBe("PARTIALLY_PAID");
    expect(s.dunningAllowed(inv.id)).toBe(true);
    s.disputeInvoice(CLIENT_A, inv.id, "Amount mismatch (dummy dispute)");
    expect(s.dunningAllowed(inv.id)).toBe(false);
  });
  it("summary: revenue ex-GST, cash by capture month != billed by issue month, margin with costs, ageing", () => {
    const s = new FinanceStore(now);
    const inv = s.createInvoice(SA, { tenantId: "client-a", basePaise: 10000000, dueDate: "2026-11-20T00:00:00.000Z", interState: false });
    s.issueInvoice(SA, inv.id); s.sendInvoice(SA, inv.id);
    s.recordPayment(SA, inv.id, { amountPaise: 5000000, provider: "manual-dummy", capturedAt: "2026-12-05T00:00:00.000Z" });
    s.recordCost(SA, { tenantId: "client-a", category: "FREELANCER", amountPaise: 3000000, incurredAt: "2026-12-03T00:00:00.000Z" });
    s.recordCost(SA, { tenantId: null, category: "TOOLING", amountPaise: 999999, incurredAt: "2026-12-03T00:00:00.000Z" });
    const sum = s.summary(SA, "client-a");
    expect(sum.revenueExGstPaise).toBe(10000000);
    expect(sum.gstOnIssuedPaise).toBe(1800000);
    expect(sum.cashReceivedPaise).toBe(5000000);
    expect(sum.cashByCaptureMonth).toEqual({ "2026-12": 5000000 });
    expect(sum.marginPaise).toBe(7000000); // overhead excluded from client margin
    expect(sum.ageing.d16_30).toBe(inv.totalPaise - 5000000); // due 20 Nov, now 9 Dec
    expect(sum.overduePaise).toBe(inv.totalPaise - 5000000);
  });
  it("Admin zero money, AM assigned only, client own non-draft only", () => {
    const s = new FinanceStore(now);
    const inv = s.createInvoice(SA, { tenantId: "client-a", basePaise: 100000, dueDate: "2026-12-20T00:00:00.000Z", interState: false });
    expect(() => s.getInvoice(ADMIN, inv.id)).toThrow(/Not found/);
    expect(() => s.summary(ADMIN, "client-a")).toThrow(/Not found/);
    expect(s.getInvoice(AM, inv.id).id).toBe(inv.id);
    expect(() => s.getInvoice(CLIENT_A, inv.id)).toThrow(/Not found/); // draft invisible
    s.issueInvoice(SA, inv.id);
    expect(s.getInvoice(CLIENT_A, inv.id).id).toBe(inv.id);
    expect(() => s.summary(CLIENT_A, "client-a")).toThrow(/not a client view/);
    expect(() => s.createInvoice(AM, { tenantId: "client-a", basePaise: 100, dueDate: "2026-12-20T00:00:00.000Z", interState: false })).toThrow(/Super Admin only/);
  });
});

describe("Approval sequencing", () => {
  function setup() {
    const s = new ApprovalSequenceStore(now);
    const a = s.create(TEAM, {
      tenantId: "client-a", title: "Creative (dummy)", sha256: HASH,
      internalApproverId: "am-1", clientApproverId: "client-a-user",
    });
    return { s, a };
  }
  it("client step invisible/undecidable until internal approves; one named decider per step", () => {
    const { s, a } = setup();
    expect(s.listForClient(CLIENT_A)).toEqual([]);
    expect(() => s.get(CLIENT_A, a.id)).toThrow(/Not found/);
    expect(() => s.decide(SA, a.id, { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 })).toThrow(/not it/);
    expect(() => s.decide(TEAM, a.id, { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 })).toThrow(/Maker cannot/);
    const afterInternal = s.decide(AM, a.id, { decision: "APPROVED", expectedVersion: 1, expectedRevision: 1 });
    expect(afterInternal.status).toBe("PENDING");
    expect(s.listForClient(CLIENT_A).map((x) => x.id)).toEqual([a.id]);
    const done = s.decide(CLIENT_A, a.id, { decision: "APPROVED", expectedVersion: 1, expectedRevision: afterInternal.revision });
    expect(done.status).toBe("APPROVED");
    expect(done.versions[0].sha256).toBe(HASH);
  });
  it("stale version/revision conflicts; changes need comment; new version supersedes + restarts sequence", () => {
    const { s, a } = setup();
    expect(() => s.decide(AM, a.id, { decision: "APPROVED", expectedVersion: 1, expectedRevision: 99 })).toThrow(/Stale/);
    expect(() => s.decide(AM, a.id, { decision: "CHANGES_REQUESTED", expectedVersion: 1, expectedRevision: 1 })).toThrow(/comment/);
    const changed = s.decide(AM, a.id, { decision: "CHANGES_REQUESTED", expectedVersion: 1, expectedRevision: 1, comment: "Fix headline (dummy)" });
    expect(changed.status).toBe("CHANGES_REQUESTED");
    expect(() => s.submitNewVersion(TEAM, a.id, { sha256: HASH })).toThrow(/Identical hash/);
    const v2 = s.submitNewVersion(TEAM, a.id, { sha256: HASH2 });
    expect(v2.currentVersion).toBe(2);
    expect(v2.versions[0].status).toBe("SUPERSEDED");
    expect(v2.versions[1].steps.map((x) => x.status)).toEqual(["PENDING", "WAITING"]);
    expect(s.listForClient(CLIENT_A)).toEqual([]); // hidden again until internal re-approves
  });
  it("delegation expires; escalation derived from due date", () => {
    const s = new ApprovalSequenceStore(now);
    const a = s.create(TEAM, {
      tenantId: "client-a", title: "Creative (dummy)", sha256: HASH,
      internalApproverId: "am-1", clientApproverId: "client-a-user",
      internalDueAt: "2026-12-08T00:00:00.000Z",
    });
    expect(s.escalations(SA)).toEqual([{ approvalId: a.id, step: "INTERNAL", assignedApproverId: "am-1", dueAt: "2026-12-08T00:00:00.000Z" }]);
    const delegated = s.delegate(AM, a.id, "INTERNAL", "admin-1", "2026-12-10T00:00:00.000Z");
    const ok = s.decide(ADMIN, a.id, { decision: "APPROVED", expectedVersion: 1, expectedRevision: delegated.revision });
    expect(ok.versions[0].steps[0].decidedById).toBe("admin-1");
  });
});

describe("Notification outbox", () => {
  const base = {
    tenantId: "client-a", aggregateType: "Invoice", aggregateId: "inv-1",
    type: "INVOICE_DUE" as const, recipientId: "client-a-user", recipientTenantId: "client-a",
    audience: "CLIENT" as const, channel: "IN_APP" as const, payload: { invoiceId: "inv-1" },
  };
  it("dedupe: same key+payload duplicate, different payload conflict", () => {
    const o = new NotificationOutbox(now);
    const first = o.enqueue(base);
    expect(o.enqueue(base).duplicate).toBe(true);
    expect(o.enqueue(base).event.id).toBe(first.event.id);
    expect(() => o.enqueue({ ...base, payload: { invoiceId: "other" } })).toThrow(/different payload/);
  });
  it("cross-tenant client event refused; internal type suppressed for client", () => {
    const o = new NotificationOutbox(now);
    expect(() => o.enqueue({ ...base, recipientTenantId: "client-b" })).toThrow(/Cross-tenant/);
    const suppressed = o.enqueue({ ...base, type: "TOKEN_EXPIRY" });
    expect(suppressed.suppressed).toMatch(/Super Admin only/);
  });
  it("delivery simulation: success, retry backoff, dead-letter after max, SA replay", () => {
    resetClock();
    const o = new NotificationOutbox(now);
    const { event } = o.enqueue(base);
    const fail = () => ({ ok: false as const, error: "provider down (simulated)" });
    let result = o.processDue(fail);
    expect(result.retried).toEqual([event.id]);
    // Not due again until backoff passes.
    expect(o.processDue(fail).deferred).toEqual([event.id]);
    for (let i = 0; i < 4; i++) {
      clock = new Date(clock.getTime() + 2 * 3_600_000);
      result = o.processDue(fail);
    }
    expect(result.deadLettered).toEqual([event.id]);
    expect(o.list(SA, "DEAD_LETTER")).toHaveLength(1);
    expect(() => o.replayDeadLetter(ADMIN, event.id, "retry (dummy)")).toThrow(/Super Admin only/);
    o.replayDeadLetter(SA, event.id, "provider restored (simulated)");
    const ok = o.processDue(() => ({ ok: true as const, providerRef: "sim-1" }));
    expect(ok.delivered).toEqual([event.id]);
    expect(() => o.replayDeadLetter(SA, event.id, "again")).toThrow(/Only DEAD_LETTER/);
  });
  it("send-time re-check cancels instead of reminding after payment", () => {
    const o = new NotificationOutbox(now);
    const { event } = o.enqueue(base);
    const result = o.processDue(() => ({ ok: true as const, providerRef: "sim" }), { stillValid: () => false });
    expect(result.cancelled).toEqual([event.id]);
    expect(o.list(SA, "CANCELLED")[0].cancelReason).toMatch(/re-check/);
  });
  it("quiet hours defer outbound client email (02:00 IST) but not IN_APP", () => {
    clock = new Date("2026-12-08T20:30:00.000Z"); // 02:00 IST next day
    const o = new NotificationOutbox(now);
    const email = o.enqueue({ ...base, channel: "EMAIL" });
    expect(new Date(email.event.availableAt).getTime()).toBeGreaterThan(clock.getTime());
    const inApp = o.enqueue({ ...base, aggregateId: "inv-2", channel: "IN_APP" });
    expect(inApp.event.availableAt).toBe(clock.toISOString());
  });
});

describe("Report / metric store", () => {
  it("metric revision supersedes, duplicate idempotent, tenant scope enforced", () => {
    resetClock();
    const m = new MetricStore(now);
    const dto = { tenantId: "client-a", platform: "meta-dummy", metric: "leads", date: "2026-12-01", value: 10, dimensions: { campaign: "dummy" }, sourceUpdatedAt: "2026-12-09T04:00:00.000Z" };
    const first = m.ingest(dto);
    expect(m.ingest(dto).duplicate).toBe(true);
    const revised = m.ingest({ ...dto, value: 12 });
    expect(revised.revised).toBe(true);
    expect(m.query(SA, "client-a")).toHaveLength(1);
    expect(m.query(SA, "client-a")[0].value).toBe(12);
    expect(m.query(SA, "client-a", { includeRevisions: true })).toHaveLength(2);
    expect(first.row.dimensionsHash).toBe(revised.row.dimensionsHash);
    expect(() => m.query(CLIENT_A, "client-a")).toThrow(/Not found/);
    expect(() => m.query(ADMIN, "client-a")).toThrow(/Not found/);
    expect(m.freshness(SA, "client-a", "meta-dummy", 60).stale).toBe(false);
    expect(m.freshness(SA, "client-a", "meta-dummy", 10).label).toMatch(/stale/);
  });
  it("report gates: labels, verdict substance, maker!=approver, publish snapshot, client published-only", () => {
    const r = new ReportStore(now);
    const report = r.create(AM, { tenantId: "client-a", title: "December report (dummy)", periodStart: "2026-12-01", periodEnd: "2026-12-31" });
    expect(() => r.get(CLIENT_A, report.id)).toThrow(/Not found/);
    expect(() => r.upsertSection(AM, report.id, { kind: "KPI", title: "Leads", body: "12", sortOrder: 1 })).toThrow(/labels/);
    r.upsertSection(AM, report.id, {
      kind: "KPI", title: "Leads", body: "12 (dummy)", sortOrder: 1,
      source: "meta-dummy", attributionWindow: "7d-click", lastSyncAt: clock.toISOString(),
    });
    expect(() => r.setVerdict(AM, report.id, { verdict: "Good", badNews: "None" })).toThrow(/substance/);
    expect(() => r.setVerdict(AM, report.id, {
      verdict: "Lead volume improved versus last month (dummy).",
      badNews: "One ad set underperformed and was paused (dummy).",
      mismatchVariancePct: 15,
    })).toThrow(/mismatchNote/);
    r.setVerdict(AM, report.id, {
      verdict: "Lead volume improved versus last month (dummy).",
      badNews: "One ad set underperformed and was paused (dummy).",
      mismatchVariancePct: 15, mismatchNote: "CRM vs platform variance labelled (dummy).",
    });
    expect(() => r.transition(AM, report.id, "PUBLISHED")).toThrow(/cannot move/);
    r.transition(AM, report.id, "IN_REVIEW");
    expect(() => r.transition(AM, report.id, "APPROVED")).toThrow(/cannot be the maker/);
    r.transition(SA, report.id, "APPROVED");
    const published = r.transition(SA, report.id, "PUBLISHED");
    expect(published.publishedSnapshot?.status).toBe("APPROVED");
    expect(r.get(CLIENT_A, report.id).status).toBe("PUBLISHED");
    expect(r.list(CLIENT_A, "client-a")).toHaveLength(1);
    expect(() => r.upsertSection(AM, report.id, { kind: "NARRATIVE", title: "X", body: "Y", sortOrder: 2 })).toThrow(/DRAFT only/);
  });
  it("publishing a successor supersedes the old published report", () => {
    const r = new ReportStore(now);
    const make = (supersedesId?: string) => {
      const rep = r.create(AM, { tenantId: "client-a", title: "R (dummy)", periodStart: "2026-12-01", periodEnd: "2026-12-31", supersedesId });
      r.upsertSection(AM, rep.id, { kind: "SUMMARY", title: "S", body: "Summary (dummy)", sortOrder: 1 });
      r.setVerdict(AM, rep.id, { verdict: "Verdict with enough substance here.", badNews: "Bad news with enough substance here." });
      r.transition(AM, rep.id, "IN_REVIEW"); r.transition(SA, rep.id, "APPROVED");
      return r.transition(SA, rep.id, "PUBLISHED");
    };
    const v1 = make();
    make(v1.id);
    expect(r.get(SA, v1.id).status).toBe("SUPERSEDED");
    expect(r.list(CLIENT_A, "client-a")).toHaveLength(1);
  });
});
