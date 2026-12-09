// apps/api/test/finance-notifications.spec.ts
// Finance / Notifications / Integrations / Jobs pure-logic suite.
// Dummy secrets only; no provider, DB, queue, or external send is touched.
import { createHmac } from "node:crypto";
import { computeGst, computeInvoiceTotals, assertInvoiceMath } from "../src/finance/gst";
import {
  canTransitionInvoice, deriveInvoiceState, allocatePayment, reconcilePayment,
  dueDunningStep, evaluateDunningStep, canViewMoney, stripMoneyFields,
  canClientViewInvoice, buildClientPayCommand,
} from "../src/finance/invoice";
import { verifyRazorpaySignature, handleRazorpayWebhook } from "../src/finance/razorpay.webhook";
import { routeNotification, recordDeliveryFailure, notificationDedupeKey } from "../src/notifications/routing";
import { buildNotificationDrafts } from "../src/notifications/notification-engine";
import {
  deriveConnectionState, tokenWarningLevel, freshnessLabel, syncRetryPolicy,
  pacingAlert, computeHealthScore, canViewHealthScore, canManageIntegrations,
} from "../src/integrations/integration-health";
import { ADAPTERS } from "../src/integrations/adapters";
import {
  QUEUE_NAMES, JOB_POLICIES, validateJobPayload, nextRetryDelayMs,
  shouldDeadLetter, queueAvailability,
} from "../src/jobs/queues";

const NOW = new Date("2026-12-08T10:00:00+05:30"); // Tuesday 10:00 IST

describe("Finance — GST and integer-paise money", () => {
  it("intra-state CGST+SGST and inter-state IGST, nearest-rupee tax", () => {
    expect(computeGst(4012700, false)).toEqual({
      basePaise: 4012700, cgstPaise: 361100, sgstPaise: 361100, igstPaise: 0, totalPaise: 4734900,
    });
    expect(computeGst(10063700, true).totalPaise).toBe(11875200);
    assertInvoiceMath(computeGst(1234500, false));
  });
  it("float or negative money is rejected, never rounded in", () => {
    expect(() => computeGst(100.5, false)).toThrow(/integer.*paise/);
    expect(() => computeGst(-100, false)).toThrow(/integer.*paise/);
    expect(() => computeInvoiceTotals([{ quantity: 1, unitPaise: 99.99 }], false)).toThrow(/paise/);
  });
  it("invoice totals derive from lines with discounts", () => {
    const t = computeInvoiceTotals(
      [{ quantity: 2, unitPaise: 100000 }, { quantity: 1, unitPaise: 50000, discountPaise: 5000 }],
      true,
    );
    expect(t.basePaise).toBe(245000);
    expect(t.igstPaise).toBe(44100);
    expect(t.totalPaise).toBe(289100);
    expect(() => computeInvoiceTotals([], false)).toThrow(/at least one line/);
    expect(() => computeInvoiceTotals([{ quantity: 1, unitPaise: 100, discountPaise: 101 }], false)).toThrow(/discount exceeds/);
  });
});

describe("Finance — invoice state machine, allocation, reconciliation", () => {
  it("only legal transitions; paid/void terminal; no void after payment", () => {
    expect(canTransitionInvoice("DRAFT", "ISSUED")).toBe(true);
    expect(canTransitionInvoice("DRAFT", "PAID")).toBe(false);
    expect(canTransitionInvoice("PAID", "VOID")).toBe(false);
    expect(canTransitionInvoice("ISSUED", "VOID", { paidPaise: 100 })).toBe(false);
    expect(canTransitionInvoice("OVERDUE", "PARTIALLY_PAID")).toBe(true);
  });
  it("derives issued/partial/paid/overdue from money + due date", () => {
    const due = new Date("2026-12-20T00:00:00Z");
    const base = { current: "ISSUED" as const, totalPaise: 100000, dueDate: due, now: NOW };
    expect(deriveInvoiceState({ ...base, paidPaise: 0 }).state).toBe("ISSUED");
    expect(deriveInvoiceState({ ...base, paidPaise: 40000 }).state).toBe("PARTIALLY_PAID");
    expect(deriveInvoiceState({ ...base, paidPaise: 100000 }).state).toBe("PAID");
    expect(deriveInvoiceState({ ...base, paidPaise: 40000, now: new Date("2026-12-21T00:00:00Z") }).state).toBe("OVERDUE");
    expect(deriveInvoiceState({ ...base, current: "DRAFT", paidPaise: 0 }).state).toBe("DRAFT");
  });
  it("allocates oldest-first, skips draft/paid/void, remainder is credit", () => {
    const inv = (id: string, state: never, due: string) => ({
      id, state, totalPaise: 50000, paidPaise: 0, dueDate: new Date(due),
    });
    const r = allocatePayment(
      [inv("b", "ISSUED" as never, "2026-12-10"), inv("a", "OVERDUE" as never, "2026-12-01"),
       inv("d", "DRAFT" as never, "2026-11-01")],
      80000, NOW,
    );
    expect(r.allocations.map((x) => [x.invoiceId, x.amountPaise])).toEqual([["a", 50000], ["b", 30000]]);
    expect(r.unallocatedPaise).toBe(0);
    expect(allocatePayment([inv("a", "ISSUED" as never, "2026-12-01")], 60000, NOW).unallocatedPaise).toBe(10000);
  });
  it("reconciliation: matched / within 10% / mismatch creates ticket + label", () => {
    expect(reconcilePayment(100000, 100000).status).toBe("MATCHED");
    expect(reconcilePayment(100000, 95000).status).toBe("WITHIN_TOLERANCE");
    const m = reconcilePayment(100000, 80000);
    expect(m.status).toBe("MISMATCH");
    expect(m.action).toBe("CREATE_TICKET_AND_LABEL_REPORT");
  });
});

describe("Finance — dunning, Admin zero-money, client Pay contract", () => {
  it("dunning Day 0/3/7/14/30 in order; pause/report-hold are human-gated", () => {
    expect(dueDunningStep(0, [])?.day).toBe(0);
    expect(dueDunningStep(20, [0, 3, 7])?.day).toBe(14);
    expect(dueDunningStep(45, [0, 3, 7, 14])?.action).toBe("REPORT_HOLD");
    expect(dueDunningStep(45, [0, 3, 7, 14, 30])).toBeNull();
    const pause = dueDunningStep(14, [0, 3, 7])!;
    expect(evaluateDunningStep(pause, { invoiceState: "OVERDUE" }).canExecute).toBe(false);
    expect(evaluateDunningStep(pause, { invoiceState: "OVERDUE", humanApproverId: "sa-1" }).canExecute).toBe(true);
    expect(evaluateDunningStep(pause, { invoiceState: "PAID", humanApproverId: "sa-1" }).canExecute).toBe(false);
  });
  it("Admin sees zero money; SA all, AM assigned, client own only", () => {
    expect(canViewMoney("ADMIN", { tenantId: "t1" })).toBe(false);
    expect(canViewMoney("TEAM", { tenantId: "t1" })).toBe(false);
    expect(canViewMoney("SUPER_ADMIN", { tenantId: "t1" })).toBe(true);
    expect(canViewMoney("ACCOUNT_MANAGER", { tenantId: "t1", assignedTenantIds: ["t1"] })).toBe(true);
    expect(canViewMoney("ACCOUNT_MANAGER", { tenantId: "t2", assignedTenantIds: ["t1"] })).toBe(false);
    expect(canViewMoney("CLIENT", { tenantId: "t1", ownTenantId: "t1" })).toBe(true);
    expect(canViewMoney("CLIENT", { tenantId: "t2", ownTenantId: "t1" })).toBe(false);
    expect(stripMoneyFields({ id: "x", totalPaise: 5, retainer: 9, name: "A" }, "ADMIN"))
      .toEqual({ id: "x", name: "A" });
  });
  it("client Pay command: own issued invoice only, no real payment", () => {
    const invoice = { id: "inv1", tenantId: "t1", state: "PARTIALLY_PAID" as const, totalPaise: 100000, paidPaise: 25000 };
    expect(canClientViewInvoice("t1", invoice)).toBe(true);
    expect(canClientViewInvoice("t2", invoice)).toBe(false);
    const cmd = buildClientPayCommand("t1", invoice);
    expect(cmd).toMatchObject({ ok: true, amountPaise: 75000, currency: "INR", execution: "NOT_CONNECTED_NO_REAL_PAYMENT" });
    expect(buildClientPayCommand("t2", invoice).ok).toBe(false);
    expect(buildClientPayCommand("t1", { ...invoice, state: "PAID", paidPaise: 100000 }).ok).toBe(false);
    expect(buildClientPayCommand("t1", { ...invoice, state: "DRAFT" }).ok).toBe(false);
  });
});

describe("Finance — Razorpay webhook HMAC, replay, mismatch (dummy secret)", () => {
  const secret = "dummy-test-secret-not-real";
  const bodyFor = (entity: Record<string, unknown>) =>
    Buffer.from(JSON.stringify({ event: "payment.captured", payload: { payment: { entity } } }));
  const sign = (b: Buffer) => createHmac("sha256", secret).update(b).digest("hex");

  it("bad signature / no secret never marks paid", async () => {
    const body = bodyFor({ id: "pay_1", status: "captured", amount: 100000, currency: "INR" });
    expect(verifyRazorpaySignature(body, "forged", secret)).toBe(false);
    expect(verifyRazorpaySignature(body, sign(body), "")).toBe(false);
    let calls = 0;
    await expect(handleRazorpayWebhook(body, "forged", {
      secret, markPaid: async () => { calls++; return "processed" as const; },
    })).rejects.toThrow(/signature invalid/);
    expect(calls).toBe(0);
  });
  it("replay with same idempotency key is duplicate, markPaid not re-called", async () => {
    const body = bodyFor({ id: "pay_2", status: "captured", amount: 100000, currency: "INR" });
    let calls = 0;
    const deps = {
      secret, expected: { amountPaise: 100000, currency: "INR" },
      markPaid: async () => { calls++; return "processed" as const; },
    };
    expect(await handleRazorpayWebhook(body, sign(body), deps)).toBe("processed");
    expect(await handleRazorpayWebhook(body, sign(body), { ...deps, seenIdempotencyKeys: ["rzp:pay_2"] })).toBe("duplicate");
    expect(calls).toBe(1);
  });
  it("amount or currency mismatch is refused before markPaid", async () => {
    let calls = 0;
    const markPaid = async () => { calls++; return "processed" as const; };
    const wrongAmount = bodyFor({ id: "pay_3", status: "captured", amount: 99900, currency: "INR" });
    expect(await handleRazorpayWebhook(wrongAmount, sign(wrongAmount), {
      secret, markPaid, expected: { amountPaise: 100000, currency: "INR" },
    })).toBe("mismatch");
    const wrongCurrency = bodyFor({ id: "pay_4", status: "captured", amount: 100000, currency: "USD" });
    expect(await handleRazorpayWebhook(wrongCurrency, sign(wrongCurrency), {
      secret, markPaid, expected: { amountPaise: 100000, currency: "INR" },
    })).toBe("mismatch");
    expect(calls).toBe(0);
  });
});

describe("Notifications — routing, dedupe, quiet hours, dead-letter", () => {
  const route = (over: Record<string, unknown>) => routeNotification({
    type: "TASK_OVERDUE", subjectId: "task1", recipientId: "u1", audience: "TEAM",
    urgency: "P3", channels: ["IN_APP", "WHATSAPP"], now: NOW, ...over,
  } as never);

  it("internal token/sync failures never notify client/team/Admin — SA only", () => {
    for (const type of ["TOKEN_EXPIRY", "SYNC_FAILURE"]) {
      for (const audience of ["CLIENT", "TEAM", "ADMIN", "ACCOUNT_MANAGER"]) {
        expect(route({ type, audience }).allowed).toBe(false);
      }
      expect(route({ type, audience: "SUPER_ADMIN" }).allowed).toBe(true);
    }
  });
  it("quiet hours defer outbound; IN_APP records now; P1 bypasses", () => {
    const nightIst = new Date("2026-12-08T23:30:00+05:30"); // Tue 23:30 IST
    const r = route({ now: nightIst });
    expect(r.decisions.find((d) => d.channel === "IN_APP")?.action).toBe("DELIVER_NOW");
    const wa = r.decisions.find((d) => d.channel === "WHATSAPP")!;
    expect(wa.action).toBe("DEFER");
    expect(wa.deliverAt.toISOString()).toBe(new Date("2026-12-09T09:00:00+05:30").toISOString());
    expect(route({ now: nightIst, urgency: "P1" }).decisions.every((d) => d.action === "DELIVER_NOW")).toBe(true);
    // Staff Sunday is quiet all day.
    const sunday = new Date("2026-12-13T11:00:00+05:30");
    expect(route({ now: sunday }).decisions.find((d) => d.channel === "WHATSAPP")?.action).toBe("DEFER");
    // Client window 09-20 in client TZ: 19:30 IST is inside for client, outside for staff.
    const evening = new Date("2026-12-08T19:30:00+05:30");
    expect(route({ now: evening, audience: "CLIENT" }).decisions.find((d) => d.channel === "WHATSAPP")?.action).toBe("DELIVER_NOW");
    expect(route({ now: evening }).decisions.find((d) => d.channel === "WHATSAPP")?.action).toBe("DEFER");
  });
  it("dedupe suppresses repeats; report-ready is exactly one, ever", () => {
    const key = notificationDedupeKey({ type: "REPORT_READY", subjectId: "rep1", recipientId: "c1", channel: "WHATSAPP", now: NOW });
    const first = route({ type: "REPORT_READY", subjectId: "rep1", recipientId: "c1", audience: "CLIENT", channels: ["WHATSAPP", "EMAIL", "IN_APP"] });
    expect(first.decisions).toHaveLength(1);
    const again = route({
      type: "REPORT_READY", subjectId: "rep1", recipientId: "c1", audience: "CLIENT",
      channels: ["WHATSAPP"], now: new Date("2026-12-20T10:00:00+05:30"), existingDedupeKeys: [key],
    });
    expect(again.decisions[0].action).toBe("SUPPRESS");
  });
  it("dead-letter after max attempts, backoff before that", () => {
    expect(recordDeliveryFailure(1, NOW).status).toBe("RETRY");
    expect(recordDeliveryFailure(4, NOW).status).toBe("RETRY");
    expect(recordDeliveryFailure(5, NOW)).toEqual({ status: "DEAD_LETTER", nextAttemptAt: null });
  });
  it("engine: token-expiry drafts go to Super Admin only, dedupe scoped per recipient+channel", () => {
    const drafts = buildNotificationDrafts({
      now: NOW, tasks: [], approvals: [], waitingTickets: [], invoices: [], contracts: [],
      connections: [{ id: "conn1", tenantId: null, type: "META", tokenExpiresAt: new Date(NOW.getTime() + 7 * 86400000) }],
      recipients: [
        { userId: "sa", tenantScope: null, role: "SUPER_ADMIN", prefs: [] },
        { userId: "admin", tenantScope: null, role: "ADMIN", prefs: [] },
        { userId: "client", tenantScope: ["t1"], role: "CLIENT", prefs: [] },
      ],
    });
    expect(drafts.length).toBeGreaterThan(0);
    expect(drafts.every((d) => d.userId === "sa")).toBe(true);
    expect(new Set(drafts.map((d) => d.dedupeKey)).size).toBe(drafts.length);
  });
});

describe("Integrations — state, stale, token warnings, pacing, health", () => {
  it("adapters are honest NOT_CONNECTED stubs; SA-only management", async () => {
    await expect(ADAPTERS.META.sync("conn1")).rejects.toThrow(/NOT_CONNECTED/);
    expect(canManageIntegrations("SUPER_ADMIN")).toBe(true);
    expect(canManageIntegrations("ADMIN")).toBe(false);
    expect(canManageIntegrations("CLIENT")).toBe(false);
  });
  it("connection state derivation incl. stale and expiring", () => {
    const base = { configured: true, freshnessMinutes: 60, now: NOW, lastSyncAt: NOW, lastSyncStatus: "OK" as const };
    expect(deriveConnectionState({ ...base, configured: false })).toBe("NOT_CONNECTED");
    expect(deriveConnectionState(base)).toBe("CONNECTED");
    expect(deriveConnectionState({ ...base, lastSyncAt: new Date(NOW.getTime() - 2 * 3600000) })).toBe("STALE");
    expect(deriveConnectionState({ ...base, lastSyncStatus: "FAILED" })).toBe("DEGRADED");
    expect(deriveConnectionState({ ...base, tokenExpiresAt: new Date(NOW.getTime() + 5 * 86400000) })).toBe("EXPIRING_SOON");
    expect(deriveConnectionState({ ...base, tokenExpiresAt: new Date(NOW.getTime() - 1000) })).toBe("DISCONNECTED");
  });
  it("token warnings at 14/7/3 days and freshness labelling", () => {
    const inDays = (d: number) => new Date(NOW.getTime() + d * 86400000);
    expect(tokenWarningLevel(NOW, inDays(20))).toBeNull();
    expect(tokenWarningLevel(NOW, inDays(14))).toBe(14);
    expect(tokenWarningLevel(NOW, inDays(7))).toBe(7);
    expect(tokenWarningLevel(NOW, inDays(3))).toBe(3);
    expect(tokenWarningLevel(NOW, inDays(-1))).toBe("EXPIRED");
    expect(freshnessLabel(null, 60, NOW).state).toBe("NEVER_SYNCED");
    expect(freshnessLabel(new Date(NOW.getTime() - 30 * 60000), 60, NOW).state).toBe("FRESH");
    const stale = freshnessLabel(new Date(NOW.getTime() - 180 * 60000), 60, NOW);
    expect(stale.state).toBe("STALE");
    expect(stale.label).toMatch(/do not trust as current/);
  });
  it("sync retry/backoff honours Retry-After, dead-letters when exhausted", () => {
    expect(syncRetryPolicy(1).delayMs).toBe(60000);
    expect(syncRetryPolicy(2).delayMs).toBe(120000);
    expect(syncRetryPolicy(1, { retryAfterSeconds: 600 }).delayMs).toBe(600000);
    expect(syncRetryPolicy(5)).toEqual({ retry: false, delayMs: 0, deadLetter: true });
  });
  it("pacing alerts >110% of cap or 3-day 2x spike; never auto-pauses", () => {
    const calm = { projectedMonthEndPaise: 100000, monthlyCapPaise: 100000, last3DaysSpendPaise: 30000, dailyAveragePaise: 10000 };
    expect(pacingAlert(calm).alert).toBe(false);
    expect(pacingAlert({ ...calm, projectedMonthEndPaise: 110000 }).alert).toBe(false); // exactly 110% is not >110%
    const over = pacingAlert({ ...calm, projectedMonthEndPaise: 110001 });
    expect(over.reasons).toContain("PROJECTED_OVER_110_PCT_OF_CAP");
    expect(over.action).toBe("ALERT_ONLY_NEVER_AUTO_PAUSE");
    expect(pacingAlert({ ...calm, last3DaysSpendPaise: 60000 }).reasons).toContain("LAST_3_DAYS_2X_DAILY_AVERAGE");
  });
  it("health score weights 30/25/20/15/10, bands 80/60/40, never client-visible", () => {
    const all = (v: number) => ({
      approvalTurnaround: v, paymentLateness: v, ticketCountAndSlaBreach: v,
      reportOpenRate: v, meetingAttendance: v,
    });
    expect(computeHealthScore(all(100))).toMatchObject({ score: 100, band: "Healthy", clientVisible: false, advisory: true });
    expect(computeHealthScore(all(80)).band).toBe("Healthy");
    expect(computeHealthScore(all(60)).band).toBe("Watch");
    expect(computeHealthScore(all(40)).band).toBe("At risk");
    expect(computeHealthScore(all(39)).band).toBe("Critical");
    // Weight check: only approvalTurnaround (30) perfect, rest 0 -> 30.
    expect(computeHealthScore({ ...all(0), approvalTurnaround: 100 }).score).toBe(30);
    expect(canViewHealthScore("CLIENT")).toBe(false);
    expect(canViewHealthScore("TEAM")).toBe(false);
    expect(canViewHealthScore("ACCOUNT_MANAGER")).toBe(true);
  });
});

describe("Jobs — queue contracts, retry/dead-letter, honest availability", () => {
  it("queue names + policies exist for sync/dunning/report/notifications/dead-letter", () => {
    expect(QUEUE_NAMES.dunning).toBe("billing:dunning");
    expect(QUEUE_NAMES.notificationDeliver).toBe("notifications:deliver");
    expect(QUEUE_NAMES.deadLetter).toBe("dead-letter");
    for (const key of Object.keys(QUEUE_NAMES) as (keyof typeof QUEUE_NAMES)[]) {
      expect(JOB_POLICIES[key].attempts).toBe(5);
      expect(JOB_POLICIES[key].deadLetterQueue).toBe("dead-letter");
    }
  });
  it("payload contract: idempotency key + explicit tenant/agency scope", () => {
    const ok = { idempotencyKey: "k1", tenantId: "t1", scope: "TENANT" as const, subjectId: "s1", enqueuedAt: NOW.toISOString() };
    expect(validateJobPayload(ok)).toEqual(ok);
    expect(() => validateJobPayload({ ...ok, idempotencyKey: "" })).toThrow(/idempotencyKey/);
    expect(() => validateJobPayload({ ...ok, tenantId: null })).toThrow(/tenantId/);
    expect(validateJobPayload({ ...ok, tenantId: null, scope: "AGENCY" }).scope).toBe("AGENCY");
  });
  it("backoff then dead-letter; no fake live queue without Redis/Valkey", () => {
    expect(nextRetryDelayMs("metaSync", 1)).toBe(60000);
    expect(nextRetryDelayMs("metaSync", 4)).toBe(480000);
    expect(nextRetryDelayMs("metaSync", 5)).toBeNull();
    expect(shouldDeadLetter("metaSync", 5)).toBe(true);
    expect(queueAvailability({})).toMatchObject({ available: false, state: "NOT_CONNECTED" });
    expect(queueAvailability({ REDIS_URL: "redis://localhost:6379" }).available).toBe(true);
  });
});
