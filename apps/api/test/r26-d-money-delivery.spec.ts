// R26-D proof: reconciliation, retainer catch-up/economics, dunning runner,
// notification taxonomy, worker lease, capacity forecast, vault honesty.
// Failure modes asserted; no fake delivery/payment success anywhere.
import { reconcileSettlements, runReconciliationJob } from "../src/finance/reconciliation";
import { planRetainerCatchUp, retainerEconomics } from "../src/finance/retainer-economics";
import { decideDelivery, tierOf } from "../src/notifications/taxonomy";
import { WorkerLeaseManager } from "../src/jobs/worker-lease";
import { planDunning, executeDunningPlan } from "../src/jobs/dunning-runner";
import { forecastCapacity } from "../src/jobs/capacity-forecast";
import { vaultStorageHonesty, planPresignedUpload, verifyFinalize } from "../src/vault/vault-honesty";

const W = { windowFrom: "2026-12-01T00:00:00Z", windowTo: "2026-12-08T00:00:00Z" };
describe("reconciliation safety net", () => {
  it("flags settled-but-unrecorded CRITICAL, never settles", () => {
    const r = reconcileSettlements({ ...W, recorded: [],
      provider: [{ providerPaymentId: "pay_1", amountPaise: 118000, currency: "INR", status: "captured" }] });
    expect(r.flags).toHaveLength(1);
    expect(r.flags[0]).toMatchObject({ kind: "SETTLED_UNRECORDED", severity: "CRITICAL",
      action: "HUMAN_REVIEW_NEVER_AUTO_SETTLE", dedupeKey: "recon:SETTLED_UNRECORDED:pay_1" });
    expect(r.settledByThisRun).toBe(0);
  });
  it("matched, amount/currency/status mismatch, duplicate + invalid rows", () => {
    const r = reconcileSettlements({ ...W,
      recorded: [
        { providerPaymentId: "pay_ok", invoiceId: "i1", tenantId: "t1", amountPaise: 100, currency: "INR", status: "CAPTURED" },
        { providerPaymentId: "pay_amt", invoiceId: "i2", tenantId: "t1", amountPaise: 100, currency: "INR", status: "CAPTURED" },
        { providerPaymentId: "pay_ref", invoiceId: "i3", tenantId: "t1", amountPaise: 100, currency: "INR", status: "CAPTURED", refundedPaise: 0 },
        { providerPaymentId: "pay_ghost", invoiceId: "i4", tenantId: "t1", amountPaise: 100, currency: "INR", status: "CAPTURED" },
        { providerPaymentId: null, invoiceId: "i5", tenantId: "t1", amountPaise: 100, currency: "INR", status: "CAPTURED" },
      ],
      provider: [
        { providerPaymentId: "pay_ok", amountPaise: 100, currency: "INR", status: "captured" },
        { providerPaymentId: "pay_ok", amountPaise: 100, currency: "INR", status: "captured" },
        { providerPaymentId: "pay_amt", amountPaise: 90, currency: "USD", status: "captured" },
        { providerPaymentId: "pay_ref", amountPaise: 100, currency: "INR", status: "refunded" },
        { providerPaymentId: "", amountPaise: -1, currency: "", status: "captured" },
        { providerPaymentId: "pay_failed", amountPaise: 100, currency: "INR", status: "failed" },
      ] });
    expect(r.matched).toBe(1);
    const kinds = r.flags.map((f) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(["DUPLICATE_PROVIDER_ROW", "AMOUNT_MISMATCH",
      "CURRENCY_MISMATCH", "STATUS_MISMATCH", "INVALID_PROVIDER_ROW", "RECORDED_NOT_AT_PROVIDER"]));
    expect(kinds).not.toContain("SETTLED_UNRECORDED"); // failed provider row needs no local row
  });
  it("truncated provider list suppresses absence flags and says INCOMPLETE", () => {
    const r = reconcileSettlements({ ...W, providerTruncated: true, provider: [],
      recorded: [{ providerPaymentId: "pay_x", invoiceId: "i", tenantId: "t", amountPaise: 1, currency: "INR", status: "CAPTURED" }] });
    expect(r.status).toBe("INCOMPLETE_PROVIDER_TRUNCATED");
    expect(r.flags).toHaveLength(0);
  });
  it("no provider / provider throws => PROVIDER_UNAVAILABLE, zero flags, no clean lie", async () => {
    expect((await runReconciliationJob({ ...W, provider: null, recorded: [] })).status).toBe("PROVIDER_UNAVAILABLE");
    const boom = await runReconciliationJob({ ...W, recorded: [],
      provider: { listSettlements: async () => { throw new Error("503"); } } });
    expect(boom).toMatchObject({ status: "PROVIDER_UNAVAILABLE", flags: [], matched: 0 });
    const fake = await runReconciliationJob({ ...W, recorded: [],
      provider: { listSettlements: async () => ({ rows: [{ providerPaymentId: "p", amountPaise: 5, currency: "INR", status: "settled" }] }) } });
    expect(fake.flags[0].kind).toBe("SETTLED_UNRECORDED");
  });
});

describe("retainer catch-up + economics", () => {
  const retainer = { id: "r1", tenantId: "t1", amountPaise: 100000, billingCycle: "MONTHLY" as const,
    status: "ACTIVE", startDate: "2026-09-01T00:00:00Z", nextInvoiceAt: "2026-09-01T00:00:00Z", endDate: null };
  it("catches up missed months once; re-run with existing periods plans zero", () => {
    const now = new Date("2026-12-09T00:00:00Z");
    const first = planRetainerCatchUp({ retainer, existingInvoices: [], now });
    expect(first.plans.map((p) => p.periodKey)).toEqual(
      ["r1:2026-09-01", "r1:2026-10-01", "r1:2026-11-01", "r1:2026-12-01"]);
    const existing = first.plans.map((p) => ({ retainerId: "r1", periodKey: p.periodKey, status: "SENT", totalPaise: 100000, dueDate: p.periodStart }));
    const second = planRetainerCatchUp({ retainer, existingInvoices: existing, now });
    expect(second.plans).toHaveLength(0);
    expect(second.skippedExisting).toHaveLength(4);
    // VOID invoice does not block regeneration
    const voided = planRetainerCatchUp({ retainer, now, existingInvoices: existing.map((e) => ({ ...e, status: "VOID" })) });
    expect(voided.plans).toHaveLength(4);
  });
  it("paused/ended/draft and endDate bound generate nothing; cap is explicit", () => {
    const now = new Date("2027-06-01T00:00:00Z");
    expect(planRetainerCatchUp({ retainer: { ...retainer, status: "PAUSED" }, existingInvoices: [], now }).plans).toHaveLength(0);
    const capped = planRetainerCatchUp({ retainer, existingInvoices: [], now, maxPeriods: 2 });
    expect(capped.plans).toHaveLength(2); expect(capped.truncated).toBe(true);
    const ended = planRetainerCatchUp({ retainer: { ...retainer, endDate: "2026-10-15T00:00:00Z" }, existingInvoices: [], now });
    expect(ended.plans.map((p) => p.periodKey)).toEqual(["r1:2026-09-01", "r1:2026-10-01"]);
  });
  it("economics: cost burn/margin from CostEntry, hours+rollover honestly unknown, renewal risk with reasons", () => {
    const e = retainerEconomics({ retainer: { ...retainer, endDate: "2026-12-20T00:00:00Z" },
      invoices: [{ retainerId: "r1", status: "OVERDUE", totalPaise: 100000, dueDate: "2026-12-01T00:00:00Z" }],
      costs: [{ tenantId: "t1", amountPaise: 130000, incurredAt: "2026-12-02T00:00:00Z" },
              { tenantId: null, amountPaise: 999999, incurredAt: "2026-12-02T00:00:00Z" }],
      periodFrom: "2026-12-01T00:00:00Z", periodTo: "2026-12-31T00:00:00Z", now: new Date("2026-12-09T00:00:00Z") });
    expect(e).toMatchObject({ invoicedPaise: 100000, costPaise: 130000, marginPaise: -30000,
      costBurnPctOfInvoiced: 130, overBurn: true, contractedHours: null });
    expect(e.rollover).toEqual({ state: "NOT_CONFIGURED", unusedPaise: null });
    expect(e.renewal.risk).toBe("HIGH");
    expect(e.renewal.reasons.length).toBeGreaterThanOrEqual(3);
    const none = retainerEconomics({ retainer, invoices: [], costs: [],
      periodFrom: "2026-12-01T00:00:00Z", periodTo: "2026-12-31T00:00:00Z", now: new Date() });
    expect(none.costBurnPctOfInvoiced).toBeNull(); // no fake 0%
    expect(none.renewal.risk).toBe("UNKNOWN_NO_END_DATE");
  });
});

describe("dunning runner", () => {
  const inv = (over: object = {}) => ({ id: "inv1", tenantId: "t1", status: "OVERDUE",
    dueDate: "2026-12-01T00:00:00Z", balancePaise: 5000, sentDunningDays: [] as number[], ...over });
  const day = new Date("2026-12-09T05:00:00Z"); // 10:30 IST, inside client window
  it("no sender => SETUP_PENDING, never sent; frozen/balance/undue skip", () => {
    const plan = planDunning({ invoices: [inv(), inv({ id: "a", status: "DISPUTED" }),
      inv({ id: "b", balancePaise: 0 }), inv({ id: "c", dueDate: "2027-01-01T00:00:00Z" })],
      now: day, senderConnected: false });
    expect(plan[0]).toMatchObject({ action: "SETUP_PENDING", day: 0, dedupeKey: "dunning:inv1:0" });
    expect(plan.slice(1).every((p) => p.action === "SKIP")).toBe(true);
  });
  it("quiet hours defer; sent steps never repeat; day14 human gate", () => {
    const night = new Date("2026-12-09T20:00:00Z"); // 01:30 IST next day
    expect(planDunning({ invoices: [inv()], now: night, senderConnected: true })[0].action).toBe("DEFER_QUIET_HOURS");
    // earliest unsent due step wins (steps never skipped silently)
    expect(planDunning({ invoices: [inv({ sentDunningDays: [0] })], now: day, senderConnected: true })[0])
      .toMatchObject({ action: "SEND_REMINDER", day: 3 });
  });
  it("day 14 without approver creates approval task only", () => {
    const late = new Date("2026-12-20T05:00:00Z");
    const plan = planDunning({ invoices: [inv({ sentDunningDays: [0, 3, 7] })], now: late, senderConnected: true });
    expect(plan[0]).toMatchObject({ action: "CREATE_HUMAN_APPROVAL_TASK", day: 14 });
    const approved = planDunning({ invoices: [inv({ sentDunningDays: [0, 3, 7] })], now: late,
      senderConnected: true, humanApprovals: { inv1: "sa-1" } });
    expect(approved[0].action).toBe("SEND_REMINDER");
  });
  it("execute: sender failure is failed, not sent; null sender sends nothing", async () => {
    const plan = planDunning({ invoices: [inv()], now: day, senderConnected: true });
    expect(await executeDunningPlan(plan, null)).toMatchObject({ sent: [] });
    const bad = await executeDunningPlan(plan, async () => { throw new Error("smtp down"); });
    expect(bad.sent).toHaveLength(0); expect(bad.failed[0].error).toContain("smtp");
    const ok = await executeDunningPlan(plan, async () => {});
    expect(ok.sent).toEqual(["dunning:inv1:0"]);
  });
});

describe("notification taxonomy", () => {
  const base = { subjectId: "s1", recipientId: "u1", recipientTenantId: "t1", eventTenantId: "t1",
    audience: "CLIENT" as const, channels: ["IN_APP", "EMAIL"] as const,
    now: new Date("2026-12-09T20:00:00Z"), permissionRecheck: () => true };
  it("tiers mapped; no provider => SETUP_PENDING outbound, in-app records", () => {
    expect(tierOf("SECURITY_ALERT")).toBe("CRITICAL");
    expect(tierOf("APPROVAL_WAITING")).toBe("ACTIONABLE");
    expect(tierOf("DUE_SOON")).toBe("DIGEST");
    const d = decideDelivery({ ...base, category: "INVOICE_DUE" });
    expect(d.map((x) => x.action)).toEqual(["RECORD_IN_APP", "SETUP_PENDING"]);
  });
  it("permission recheck failure / cross-tenant / throw suppresses everything (fail closed)", () => {
    for (const over of [{ permissionRecheck: () => false },
      { recipientTenantId: "t2" }, { permissionRecheck: () => { throw new Error("db"); } }]) {
      const d = decideDelivery({ ...base, ...over, category: "SECURITY_ALERT",
        connectedProviders: { EMAIL: true } });
      expect(d.every((x) => x.action === "SUPPRESS_PERMISSION")).toBe(true);
    }
  });
  it("critical bypasses quiet hours+preference; actionable defers; digest batches; dedupe suppresses", () => {
    const crit = decideDelivery({ ...base, category: "SECURITY_ALERT",
      connectedProviders: { EMAIL: true }, preferenceEnabled: () => false });
    expect(crit[1].action).toBe("SEND_NOW");
    const act = decideDelivery({ ...base, category: "INVOICE_DUE", connectedProviders: { EMAIL: true } });
    expect(act[1].action).toBe("DEFER_QUIET_HOURS");
    const dig = decideDelivery({ ...base, category: "DUE_SOON", connectedProviders: { EMAIL: true } });
    expect(dig[1].action).toBe("BATCH_DIGEST");
    const dup = decideDelivery({ ...base, category: "DUE_SOON", connectedProviders: { EMAIL: true },
      existingDedupeKeys: new Set([dig[1].dedupeKey]) });
    expect(dup[1].action).toBe("SUPPRESS_DUPLICATE");
    const pref = decideDelivery({ ...base, category: "DUE_SOON", connectedProviders: { EMAIL: true },
      preferenceEnabled: () => false });
    expect(pref[1].action).toBe("SUPPRESS_PREFERENCE");
    expect(pref[0].action).toBe("RECORD_IN_APP"); // record survives preference
  });
});

describe("worker lease/heartbeat/reclaim + fencing", () => {
  it("live holder blocks, heartbeat extends, expiry reclaims, stale holder fenced out", () => {
    let t = 0;
    const m = new WorkerLeaseManager(() => t, 1000);
    const a = m.claim("job1", "w1")!;
    expect(m.claim("job1", "w2")).toBeNull();
    t = 900; expect(m.heartbeat("job1", "w1", a.fencingToken)).toBe(true);
    t = 1500; expect(m.claim("job1", "w2")).toBeNull(); // heartbeat extended to 1900
    t = 2000; expect(m.reclaimable()).toHaveLength(1);
    expect(m.heartbeat("job1", "w1", a.fencingToken)).toBe(false); // no resurrection
    const b = m.claim("job1", "w2")!;
    expect(b.fencingToken).toBeGreaterThan(a.fencingToken);
    expect(m.release("job1", "w1", a.fencingToken)).toBe(false); // stale cannot complete
    expect(m.isCurrent("job1", "w2", b.fencingToken)).toBe(true);
    expect(m.release("job1", "w2", b.fencingToken)).toBe(true);
    expect(m.health().activeLeases).toBe(0);
  });
});

describe("capacity forecast", () => {
  it("hours not counts, leave reduces, overdue slips to week 1, unknown estimates separate, tentative apart", () => {
    const f = forecastCapacity({
      people: [{ userId: "u1", capacityHoursPerWeek: 40 }],
      leave: [{ userId: "u1", startDate: "2026-12-07T00:00:00Z", endDate: "2026-12-08T00:00:00Z" }],
      tasks: [
        { id: "a", status: "TODO", estimateHours: 30, dueDate: "2026-12-01T00:00:00Z", assigneeUserIds: ["u1"] },
        { id: "b", status: "TODO", estimateHours: null, dueDate: "2026-12-09T00:00:00Z", assigneeUserIds: ["u1"] },
        { id: "c", status: "DONE", estimateHours: 99, dueDate: "2026-12-09T00:00:00Z", assigneeUserIds: ["u1"] },
      ],
      tentative: [{ userId: "u1", hours: 10, weekStart: "2026-12-07T00:00:00Z", label: "pitch" }],
      from: new Date("2026-12-09T00:00:00Z"), weeks: 1 });
    expect(f[0]).toMatchObject({ weekStart: "2026-12-07", leaveDaysInWeek: 2, capacityHours: 24,
      committedHours: 30, tentativeHours: 10, freeHours: -16, overloaded: true, unknownEstimateTasks: 1 });
  });
});

describe("vault honesty + presigned design", () => {
  const hash = "a".repeat(64);
  it("metadata-only labelled, not downloadable; hash alone is unverified", () => {
    expect(vaultStorageHonesty({ version: 1, s3Key: "vault/t/uuid" }))
      .toMatchObject({ state: "METADATA_ONLY_NO_BYTES", downloadable: false });
    expect(vaultStorageHonesty({ version: 1, sha256: hash, sizeBytes: 10 }).state)
      .toBe("HASH_RECORDED_UNVERIFIED");
    expect(vaultStorageHonesty({ version: 1, sha256: hash, sizeBytes: 10 }, { bytesVerified: true }).state)
      .toBe("VERIFIED_BYTES");
  });
  it("intent: OCC/mime/size/hash validated; no storage => SETUP_PENDING, no fake URL", () => {
    const base = { tenantId: "t1", documentId: "d1", currentVersion: 2, expectedCurrentVersion: 2,
      declaredSha256: hash, declaredSizeBytes: 100, mimeType: "application/pdf",
      storageConnected: false, now: new Date() };
    expect(planPresignedUpload(base)).toMatchObject({ ok: true, state: "SETUP_PENDING" });
    expect(planPresignedUpload({ ...base, expectedCurrentVersion: 1 }).ok).toBe(false);
    expect(planPresignedUpload({ ...base, mimeType: "application/x-msdownload" }).ok).toBe(false);
    expect(planPresignedUpload({ ...base, declaredSha256: "xyz" }).ok).toBe(false);
    const ready = planPresignedUpload({ ...base, storageConnected: true });
    expect(ready).toMatchObject({ ok: true, state: "INTENT_READY", nextVersion: 3 });
    if (ready.ok && ready.state === "INTENT_READY") expect(ready.objectKey).toContain(hash);
  });
  it("finalize rejects hash/size mismatch and OCC move", () => {
    const intent = { declaredSha256: hash, declaredSizeBytes: 100, expectedCurrentVersion: 2 };
    expect(verifyFinalize({ intent, observed: { sha256: hash, sizeBytes: 100 }, currentVersionNow: 2 }).ok).toBe(true);
    expect(verifyFinalize({ intent, observed: { sha256: "b".repeat(64), sizeBytes: 100 }, currentVersionNow: 2 }).ok).toBe(false);
    expect(verifyFinalize({ intent, observed: { sha256: hash, sizeBytes: 99 }, currentVersionNow: 2 }).ok).toBe(false);
    expect(verifyFinalize({ intent, observed: { sha256: hash, sizeBytes: 100 }, currentVersionNow: 3 }).ok).toBe(false);
  });
});
