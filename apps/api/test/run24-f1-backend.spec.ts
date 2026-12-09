// Run24 F1 — D-04 Razorpay settlement, D-06 assignment kind, D-17
// finance-summary caps. Fake delegates only: NO real DB/Razorpay claim.
// RLS widening for the webhook tx is in migration
// 20261209040000_run24_f1_razorpay_assignment_rls (not proven here).
import { resolveAssignmentKind } from "../src/assignments/assignment-rules";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import { WorkflowRepository, type TxRunner, type WorkflowActor } from "../src/domain/db-workflow-repository";
import {
  outstandingBalancePaise, settleRazorpayPayment,
} from "../src/finance/razorpay-settlement";

type Row = Record<string, unknown>;

function settlementHarness(status: string, priorPayments: Row[] = []) {
  const invoice: Row = {
    id: "inv-1", tenantId: "tenant-a", totalPaise: 118000, status,
    version: 3, razorpayPaymentId: null, webhookIdempotencyKey: null,
  };
  const payments: Row[] = [...priorPayments];
  const webhookEvents: Row[] = [];
  const outbox: Row[] = [];
  const tx = {
    invoice: {
      updateMany: async (a: { where: Row; data: Row }) => {
        const statuses = (a.where.status as { in: string[] }).in;
        if (!statuses.includes(invoice.status as string) || a.where.version !== invoice.version) {
          return { count: 0 };
        }
        Object.assign(invoice, a.data, { version: (invoice.version as number) + 1 });
        return { count: 1 };
      },
    },
    payment: {
      findFirst: async (a: { where: { providerPaymentId: string } }) =>
        payments.find((x) => x.providerPaymentId === a.where.providerPaymentId) ?? null,
      createMany: async (a: { data: Row[] }) => { payments.push(...a.data); return { count: a.data.length }; },
    },
    webhookEvent: {
      createMany: async (a: { data: Row[] }) => { webhookEvents.push(...a.data); return { count: a.data.length }; },
    },
    outboxEvent: {
      createMany: async (a: { data: Row[] }) => { outbox.push(...a.data); return { count: a.data.length }; },
    },
  };
  const settle = (amountPaise: number, paymentId = "pay_1") => settleRazorpayPayment(
    tx as never,
    {
      invoice: invoice as never, paymentId, idempotencyKey: `rzp:${paymentId}`,
      amountPaise,
      balancePaise: outstandingBalancePaise(invoice as never, payments as never),
      payloadHash: "hash-1", now: new Date("2026-12-09T00:00:00Z"),
    },
  );
  return { invoice, payments, webhookEvents, outbox, settle };
}

describe("D-04 Razorpay settlement", () => {
  it.each(["ISSUED", "SENT", "UNPAID", "OVERDUE"])(
    "%s settles to PAID with Payment+WebhookEvent+Outbox rows",
    async (status) => {
      const h = settlementHarness(status);
      expect(await h.settle(118000)).toBe("processed");
      expect(h.invoice).toMatchObject({ status: "PAID", razorpayPaymentId: "pay_1", version: 4 });
      expect(h.payments).toHaveLength(1);
      expect(h.payments[0]).toMatchObject({
        tenantId: "tenant-a", invoiceId: "inv-1", provider: "razorpay",
        providerPaymentId: "pay_1", amountPaise: 118000, status: "CAPTURED",
      });
      expect(h.webhookEvents).toHaveLength(1);
      expect(h.webhookEvents[0]).toMatchObject({
        provider: "razorpay", externalEventId: "pay_1", status: "PROCESSED", payloadHash: "hash-1",
      });
      expect(h.payments[0].webhookEventId).toBe(h.webhookEvents[0].id);
      expect(h.outbox).toHaveLength(1);
      expect(h.outbox[0]).toMatchObject({
        aggregateType: "Invoice", aggregateId: "inv-1", eventType: "PAYMENT_CAPTURED",
      });
      // Replay: duplicate, no second rows.
      expect(await h.settle(118000)).toBe("duplicate");
      expect(h.payments).toHaveLength(1);
      expect(h.webhookEvents).toHaveLength(1);
      expect(h.outbox).toHaveLength(1);
    },
  );

  it("PARTIALLY_PAID settles on the remaining balance, not the total", async () => {
    const h = settlementHarness("PARTIALLY_PAID", [
      { id: "p0", tenantId: "tenant-a", invoiceId: "inv-1", providerPaymentId: "manual-1", amountPaise: 18000, status: "CAPTURED", refundedPaise: 0 },
    ]);
    expect(await h.settle(118000)).toBe("mismatch"); // full total is now an overpayment
    expect(h.invoice.status).toBe("PARTIALLY_PAID");
    expect(await h.settle(100000)).toBe("processed");
    expect(h.invoice.status).toBe("PAID");
    expect(h.payments).toHaveLength(2);
    expect(h.payments[1].amountPaise).toBe(100000);
  });

  it.each(["DRAFT", "PAID", "DISPUTED", "VOID"])(
    "%s never settles and writes no rows",
    async (status) => {
      const h = settlementHarness(status);
      expect(await h.settle(118000)).toBe("mismatch");
      expect(h.invoice.status).toBe(status);
      expect(h.payments).toHaveLength(0);
      expect(h.webhookEvents).toHaveLength(0);
      expect(h.outbox).toHaveLength(0);
    },
  );

  it("unknown partially-refunded balance throws instead of guessing", () => {
    expect(() => outstandingBalancePaise(
      { totalPaise: 118000 } as never,
      [{ amountPaise: 18000, status: "PARTIALLY_REFUNDED", refundedPaise: 0 }] as never,
    )).toThrow(/unknown refunded amount/);
  });
});

describe("D-06 assignment kind", () => {
  it("assign: AM filed as ACCOUNT_MANAGER, Team as TEAM, never the default", () => {
    expect(resolveAssignmentKind({ role: "ACCOUNT_MANAGER" })).toBe("ACCOUNT_MANAGER");
    expect(resolveAssignmentKind({ role: "TEAM" })).toBe("TEAM");
    expect(resolveAssignmentKind({ role: "ACCOUNT_MANAGER", explicitKind: "ACCOUNT_MANAGER" }))
      .toBe("ACCOUNT_MANAGER");
  });
  it("explicit kind mismatching role is refused", () => {
    expect(() => resolveAssignmentKind({ role: "ACCOUNT_MANAGER", explicitKind: "TEAM" }))
      .toThrow(/does not match/);
    expect(() => resolveAssignmentKind({ role: "TEAM", explicitKind: "ACCOUNT_MANAGER" }))
      .toThrow(/does not match/);
    expect(() => resolveAssignmentKind({ role: "TEAM", explicitKind: "BOSS" }))
      .toThrow(/Invalid assignment kind/);
  });
  it("reassign: AM->AM preserves ACCOUNT_MANAGER; role change follows new holder", () => {
    expect(resolveAssignmentKind({ role: "ACCOUNT_MANAGER", preserveKind: "ACCOUNT_MANAGER" }))
      .toBe("ACCOUNT_MANAGER");
    expect(resolveAssignmentKind({ role: "TEAM", preserveKind: "ACCOUNT_MANAGER" })).toBe("TEAM");
    expect(resolveAssignmentKind({ role: "ACCOUNT_MANAGER", preserveKind: "TEAM" }))
      .toBe("ACCOUNT_MANAGER");
  });
  it("regression: an ops-assigned AM is counted by the ACTIVE gate facts", async () => {
    const kind = resolveAssignmentKind({ role: "ACCOUNT_MANAGER" });
    const assignments = [{ tenantId: "tenant-a", kind, unassignedAt: null, userId: "am-1" }];
    const count = (rows: Row[]) => async (a: { where: Row }) =>
      rows.filter((r) => Object.entries(a.where).every(([k, v]) => r[k] === v)).length;
    const tx = {
      clientContact: { count: count([{ tenantId: "tenant-a", isActive: true }]) },
      businessUnit: { count: count([{ tenantId: "tenant-a" }]) },
      taxProfile: { count: count([{ tenantId: "tenant-a" }]) },
      contract: { count: async () => 1 },
      // R25-G: onboardingFacts now findMany + verifies holder is an
      // active, identity-linked ACCOUNT_MANAGER (stale rows don't count).
      clientAssignment: {
        count: count(assignments),
        findMany: async (a: { where: Row }) =>
          assignments.filter((r) => Object.entries(a.where).every(([k, v]) => r[k as keyof typeof r] === v)),
      },
      user: {
        findMany: async () => [
          { id: "am-1", role: "ACCOUNT_MANAGER", isActive: true, keycloakId: "kc-am-1" },
        ],
      },
    };
    const facts = await new WorkflowRepository().onboardingFacts(tx as never, "tenant-a");
    expect(facts.accountManagers).toBe(1);
  });
});

describe("D-17 finance summary caps", () => {
  it("aggregates beyond the old 500-invoice / 1000-payment / 1000-cost caps", async () => {
    const invoices = Array.from({ length: 501 }, (_, i) => ({
      id: `inv-${String(i).padStart(4, "0")}`, tenantId: "tenant-a", status: "ISSUED",
      baseAmountPaise: 100, cgstPaise: 9, sgstPaise: 9, igstPaise: 0,
      totalPaise: 118, dueDate: new Date("2027-01-01T00:00:00Z"),
    }));
    const payments = Array.from({ length: 1001 }, (_, i) => ({
      id: `pay-${String(i).padStart(4, "0")}`, tenantId: "tenant-a",
      invoiceId: invoices[i % invoices.length].id, amountPaise: 10,
      status: "CAPTURED", refundedPaise: 0, capturedAt: new Date("2026-12-01T00:00:00Z"),
    }));
    const costs = Array.from({ length: 1001 }, (_, i) => ({
      id: `cost-${String(i).padStart(4, "0")}`, tenantId: "tenant-a", amountPaise: 1,
    }));
    const page = (rows: Row[]) => async (a: { skip?: number; take?: number }) =>
      rows.slice(a.skip ?? 0, (a.skip ?? 0) + (a.take ?? rows.length));
    const tx = {
      invoice: { findMany: page(invoices as Row[]) },
      payment: { findMany: page(payments as Row[]) },
      costEntry: { findMany: page(costs as Row[]) },
      creditNote: { findMany: page([] as Row[]) },
    };
    const runner: TxRunner = {
      scoped: async (_t, fn) => fn(tx as never),
      agency: async (fn) => fn(tx as never),
      system: async (fn) => fn(tx as never),
    };
    const lf = new DbLifecycleFinanceService(
      new WorkflowRepository(runner), () => new Date("2026-12-09T00:00:00Z"),
    );
    const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
    const summary = await lf.financeSummary(sa, "tenant-a");
    expect(summary.revenueExGstPaise).toBe(50100);
    expect(summary.gstOnIssuedPaise).toBe(501 * 18);
    expect(summary.cashReceivedPaise).toBe(10010);
    expect(summary.costPaise).toBe(1001);
    expect(summary.marginPaise).toBe(50100 - 1001);
  });
});
