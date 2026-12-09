// Run18 Worker C — partial refunds + gap-free invoice sequence + report
// freeze (F-362). Fake/injected Prisma delegates + fake TxRunner: NO real
// database is touched. The fake adds the Run18 delegates
// (invoiceSequence.upsert, paymentRefund) to the Run17 surface; its
// upsert body is synchronous, modelling the atomic counter-row increment
// (real concurrency/RLS proof remains PGlite/DB scope, not this file).
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import {
  DbLifecycleFinanceService, financialYearOf, formatInvoiceNumber, netPaidPaise,
} from "../src/domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type TxRunner, type WorkflowActor,
} from "../src/domain/db-workflow-repository";

type Row = Record<string, unknown>;
const clone = <T>(v: T): T => {
  if (v instanceof Date) return new Date(v.getTime()) as T;
  if (Array.isArray(v)) return v.map((x) => clone(x)) as T;
  if (v !== null && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, clone(x)])) as T;
  }
  return v;
};
function matchWhere(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(val);
      if ("lte" in c) return (val as Date) <= (c.lte as Date);
      if ("gte" in c) return (val as Date) >= (c.gte as Date);
      return false;
    }
    if (val instanceof Date && cond instanceof Date) return val.getTime() === cond.getTime();
    return val === cond;
  });
}

class FakePrisma {
  tables = new Map<string, Row[]>();
  private counter = 0;
  private tick = 0;
  constructor(private readonly run18Delegates = true) {}
  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  seed(table: string, row: Row): Row {
    const r = { version: 1, createdAt: new Date("2026-12-01T00:00:00Z"), updatedAt: new Date("2026-12-01T00:00:00Z"), ...row };
    this.rows(table).push(r);
    return r;
  }
  delegate(table: string) {
    return {
      create: async ({ data }: { data: Row }) => {
        this.counter += 1; this.tick += 1;
        const now = new Date(Date.UTC(2026, 11, 9, 0, 0, this.tick));
        const row: Row = {
          id: `${table}-${this.counter}`, version: 1, attempts: 0, refundedPaise: 0,
          createdAt: now, updatedAt: now, ...clone(data),
        };
        this.rows(table).push(row);
        return clone(row);
      },
      findFirst: async (args: { where?: Row; orderBy?: Row } = {}) => {
        const found = this.sorted(table, args.where, args.orderBy);
        return found.length ? clone(found[0]) : null;
      },
      findMany: async (args: { where?: Row; orderBy?: Row; take?: number } = {}) => {
        const found = this.sorted(table, args.where, args.orderBy);
        return clone(args.take ? found.slice(0, args.take) : found);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        let count = 0;
        for (const row of this.rows(table)) {
          if (!matchWhere(row, where)) continue;
          for (const [k, v] of Object.entries(data)) {
            if (v !== null && typeof v === "object" && !(v instanceof Date) && "increment" in (v as Row)) {
              row[k] = (row[k] as number) + ((v as Row).increment as number);
            } else row[k] = clone(v);
          }
          row.updatedAt = new Date();
          count += 1;
        }
        return { count };
      },
      count: async ({ where }: { where?: Row } = {}) => {
        return this.rows(table).filter((r) => matchWhere(r, where)).length;
      },
      deleteMany: async ({ where }: { where?: Row } = {}) => {
        const before = this.rows(table).length;
        this.tables.set(table, this.rows(table).filter((r) => !matchWhere(r, where)));
        return { count: before - this.rows(table).length };
      },
    };
  }
  private sorted(table: string, where?: Row, orderBy?: Row): Row[] {
    const found = this.rows(table).filter((r) => matchWhere(r, where));
    if (orderBy) {
      const [key, dir] = Object.entries(orderBy)[0];
      found.sort((a, b) => {
        const av = a[key] as never, bv = b[key] as never;
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return dir === "desc" ? -cmp : cmp;
      });
    }
    return found;
  }
  tx(): never {
    const names = [
      "lead", "proposal", "tenant", "clientAssignment", "clientContact",
      "businessUnit", "taxProfile", "contract", "retainer", "invoice",
      "payment", "costEntry", "approval", "approvalVersion", "report",
      "reportSection", "reportSectionFigure", "metricSnapshot", "outboxEvent", "f120Item", "auditLog",
      ...(this.run18Delegates ? ["paymentRefund", "creditNote"] : []),
    ];
    const delegates: Row = Object.fromEntries(names.map((n) => [n, this.delegate(n)]));
    if (this.run18Delegates) {
      delegates.invoiceSequence = {
        // Synchronous body = atomic increment, modelling the counter-row
        // lock of INSERT ... ON CONFLICT DO UPDATE in one transaction.
        upsert: async ({ where, create, update }: {
          where: { agencyKey_series_financialYear: Row }; create: Row; update: Row;
        }) => {
          const key = where.agencyKey_series_financialYear;
          const existing = this.rows("invoiceSequence").find((r) => matchWhere(r, key));
          if (!existing) {
            this.counter += 1;
            const row: Row = {
              id: `invoiceSequence-${this.counter}`, version: 1,
              createdAt: new Date(), updatedAt: new Date(), ...clone(create),
            };
            this.rows("invoiceSequence").push(row);
            return clone(row);
          }
          for (const [k, v] of Object.entries(update)) {
            if (v !== null && typeof v === "object" && "increment" in (v as Row)) {
              existing[k] = (existing[k] as number) + ((v as Row).increment as number);
            } else existing[k] = clone(v);
          }
          return clone(existing);
        },
      };
    }
    return delegates as never;
  }
}

function harness(nowIso = "2026-12-09T00:00:00.000Z", run18Delegates = true) {
  const fake = new FakePrisma(run18Delegates);
  const runner: TxRunner = {
    scoped: async (_tenantId, fn) => fn(fake.tx()),
    agency: async (fn) => fn(fake.tx()),
    system: async (fn) => fn(fake.tx()),
  };
  const repo = new WorkflowRepository(runner);
  const now = () => new Date(nowIso);
  fake.seed("tenant", { id: "tenant-a", brandName: "Client A", legalName: "Client A", status: "ACTIVE" });
  fake.seed("tenant", { id: "tenant-b", brandName: "Client B", legalName: "Client B", status: "ACTIVE" });
  return {
    fake,
    lf: new DbLifecycleFinanceService(repo, now),
    content: new DbContentWorkflowService(repo, now),
  };
}
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const sa2: WorkflowActor = { id: "sa-2", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const admin: WorkflowActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null };

async function paidInvoice(nowIso?: string) {
  const h = harness(nowIso);
  const invoice = await h.lf.createInvoice(sa, "tenant-a", {
    basePaise: 100000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
  });
  await h.lf.issueInvoice(sa, "tenant-a", invoice.id);
  await h.lf.sendInvoice(sa, "tenant-a", invoice.id);
  const { payment } = await h.lf.recordPayment(sa, "tenant-a", invoice.id, {
    amountPaise: 118000, provider: "bank", providerPaymentId: "pay_full",
  });
  return { ...h, invoice, payment };
}

describe("invoice sequence (F-362)", () => {
  it("FY label + number format", () => {
    expect(financialYearOf(new Date("2026-12-09T00:00:00Z"))).toBe("2026-27");
    expect(financialYearOf(new Date("2027-02-01T00:00:00Z"))).toBe("2026-27");
    expect(financialYearOf(new Date("2027-04-01T00:00:00Z"))).toBe("2027-28");
    expect(formatInvoiceNumber("2026-27", 1)).toBe("INV/26-27/0001");
  });

  it("caller-supplied number is rejected (Run19); sequence is per-agency across tenants", async () => {
    const { lf, fake } = harness();
    await expect(lf.createInvoice(sa, "tenant-a", {
      number: "HACK-999", basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    })).rejects.toMatchObject({ code: "validation", reason: "CALLER_INVOICE_NUMBER" });
    expect(fake.rows("invoice")).toHaveLength(0); // rejected before any write
    const a = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    const b = await lf.createInvoice(sa, "tenant-b", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    expect(a.number).toBe("INV/26-27/0001");
    expect(b.number).toBe("INV/26-27/0002");
    expect(fake.rows("invoiceSequence")).toHaveLength(1);
    expect(fake.rows("invoiceSequence")[0]).toMatchObject({ agencyKey: "agency", series: "INV", financialYear: "2026-27", lastValue: 2 });
    expect(fake.rows("invoice")[0]).toMatchObject({ series: "INV", financialYear: "2026-27", sequenceValue: 1 });
  });

  it("concurrent creations get unique gap-free numbers (fake atomic upsert)", async () => {
    const { lf } = harness();
    const invoices = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      lf.createInvoice(sa, i % 2 ? "tenant-a" : "tenant-b", {
        basePaise: 1000 + i, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
        idempotencyKey: `conc-${i}`,
      })));
    const numbers = invoices.map((i) => i.number).sort();
    expect(numbers).toEqual(Array.from({ length: 10 }, (_, i) =>
      `INV/26-27/${String(i + 1).padStart(4, "0")}`));
  });

  it("idempotent replay and void consume/reuse no number", async () => {
    const { lf, fake } = harness();
    const first = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false, idempotencyKey: "k1",
    });
    const replay = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false, idempotencyKey: "k1",
    });
    expect(replay.id).toBe(first.id);
    await lf.voidInvoice(sa, "tenant-a", first.id, "wrong amount");
    const next = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 2000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    expect(next.number).toBe("INV/26-27/0002"); // voided 0001 never reused
    expect(fake.rows("invoiceSequence")[0].lastValue).toBe(2);
  });

  it("new financial year starts a fresh series", async () => {
    const { lf } = harness("2027-04-01T00:00:00.000Z");
    const inv = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 1000, dueDate: "2027-04-20T00:00:00.000Z", interState: false,
    });
    expect(inv.number).toBe("INV/27-28/0001");
  });

  it("delegate-absent fake fails closed (Run19: max+1 fallback deleted)", async () => {
    // No invoiceSequence delegate AND no raw SQL = incomplete fake.
    // A stale client on a REAL DB takes the raw-counter path instead
    // (run19 spec); silently scanning visible invoices for max+1 was
    // not gap-free and RLS-scope-blind, so it no longer exists.
    const { lf, fake } = harness("2026-12-09T00:00:00.000Z", false);
    await expect(lf.createInvoice(sa, "tenant-a", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    })).rejects.toMatchObject({ code: "conflict", reason: "STALE_CLIENT_UNAVAILABLE" });
    expect(fake.rows("invoice")).toHaveLength(0);
  });
});

describe("partial refunds (F-362)", () => {
  it("partial refund reopens receivable + reduces cash; remainder to full refund", async () => {
    const { lf, invoice, payment, fake } = await paidInvoice();
    expect((await lf.getInvoice(sa, "tenant-a", invoice.id)).status).toBe("PAID");
    const partial = await lf.refundPayment(sa, "tenant-a", payment.id, 18000,
      { idempotencyKey: "refund-1", reason: "goodwill" }) as Row;
    expect(partial).toMatchObject({ status: "PARTIALLY_REFUNDED", refundedPaise: 18000 });
    const reopened = await lf.getInvoice(sa, "tenant-a", invoice.id);
    expect(reopened.status).toBe("PARTIALLY_PAID");
    expect(reopened.paidAt).toBeNull();
    const summary = await lf.financeSummary(sa, "tenant-a");
    expect(summary).toMatchObject({ cashReceivedPaise: 100000, outstandingPaise: 18000 });
    expect(fake.rows("paymentRefund")).toHaveLength(1);
    expect(fake.rows("paymentRefund")[0]).toMatchObject({
      tenantId: "tenant-a", paymentId: payment.id, invoiceId: invoice.id, amountPaise: 18000,
    });
    const full = await lf.refundPayment(sa, "tenant-a", payment.id, 100000,
      { idempotencyKey: "refund-2" }) as Row;
    expect(full).toMatchObject({ status: "REFUNDED", refundedPaise: 118000 });
    expect((await lf.getInvoice(sa, "tenant-a", invoice.id)).status).toBe("SENT");
    const after = await lf.financeSummary(sa, "tenant-a");
    expect(after).toMatchObject({ cashReceivedPaise: 0, outstandingPaise: 118000 });
  });

  it("idempotent replay is a no-op; mismatched reuse conflicts", async () => {
    const { lf, payment, fake } = await paidInvoice();
    await lf.refundPayment(sa, "tenant-a", payment.id, 10000, { idempotencyKey: "r1" });
    const replay = await lf.refundPayment(sa, "tenant-a", payment.id, 10000,
      { idempotencyKey: "r1" }) as Row;
    expect(replay.refundedPaise).toBe(10000);
    expect(fake.rows("paymentRefund")).toHaveLength(1);
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 11000, { idempotencyKey: "r1" }))
      .rejects.toMatchObject({ reason: "IDEMPOTENCY_CONFLICT" });
    // provider refund id dedupes the same way
    await lf.refundPayment(sa, "tenant-a", payment.id, 5000, { providerRefundId: "rfnd_1" });
    const replay2 = await lf.refundPayment(sa, "tenant-a", payment.id, 5000,
      { providerRefundId: "rfnd_1" }) as Row;
    expect(replay2.refundedPaise).toBe(15000);
  });

  it("negative, zero, float and over-refund are refused; state unchanged", async () => {
    const { lf, payment } = await paidInvoice();
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, -1))
      .rejects.toMatchObject({ code: "validation" });
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 0))
      .rejects.toMatchObject({ code: "validation" });
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 100.5))
      .rejects.toMatchObject({ code: "validation" });
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 118001, { idempotencyKey: "over-1" }))
      .rejects.toMatchObject({ reason: "REFUND_EXCEEDS_CAPTURED" });
    // keyless refund is refused outright (Run19): retry cannot double-refund
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 1000))
      .rejects.toMatchObject({ code: "validation", reason: "REFUND_IDEMPOTENCY_REQUIRED" });
    await lf.refundPayment(sa, "tenant-a", payment.id, 118000, { idempotencyKey: "full-1" });
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 1, { idempotencyKey: "after-full" }))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
  });

  it("legacy PARTIALLY_REFUNDED with unknown amount is refused, never guessed", async () => {
    const { lf, fake, invoice } = await paidInvoice();
    fake.seed("payment", {
      id: "pay-legacy", tenantId: "tenant-a", invoiceId: invoice.id, provider: "bank",
      amountPaise: 50000, refundedPaise: 0, status: "PARTIALLY_REFUNDED",
      capturedAt: new Date("2026-12-05T00:00:00Z"),
    });
    await expect(lf.refundPayment(sa, "tenant-a", "pay-legacy", 1000, { idempotencyKey: "legacy-1" }))
      .rejects.toMatchObject({ reason: "REFUND_STATE_UNKNOWN" });
  });

  it("Admin cannot refund; cross-tenant payment is opaque", async () => {
    const { lf, payment } = await paidInvoice();
    await expect(lf.refundPayment(admin, "tenant-a", payment.id, 1000))
      .rejects.toMatchObject({ code: "forbidden" });
    await expect(lf.refundPayment(sa, "tenant-b", payment.id, 1000, { idempotencyKey: "x-tenant" }))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("netPaidPaise: captured minus refunded, REFUNDED is zero even legacy", () => {
    const rows = [
      { status: "CAPTURED", amountPaise: 1000, refundedPaise: 0 },
      { status: "PARTIALLY_REFUNDED", amountPaise: 1000, refundedPaise: 400 },
      { status: "REFUNDED", amountPaise: 1000, refundedPaise: 0 },
      { status: "FAILED", amountPaise: 1000, refundedPaise: 0 },
    ] as never[];
    expect(netPaidPaise(rows)).toBe(1600);
  });
});

describe("report published-snapshot freeze (F-362)", () => {
  it("publish freezes header + sections with a hash; sections lock after", async () => {
    const { content, fake } = harness();
    const report = await content.createReport(sa, "tenant-a", {
      title: "December report", periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2026-12-31T00:00:00.000Z", source: "Meta Graph API",
      lastSyncAt: "2026-12-09T00:00:00.000Z",
    });
    const leads = await content.ingestMetric(sa, "tenant-a", {
      platform: "meta", metric: "leads", date: "2026-12-08T00:00:00.000Z", value: 42,
      attributionWindow: "7d click", sourceUpdatedAt: "2026-12-09T00:00:00.000Z",
    });
    await content.upsertReportSection(sa, "tenant-a", report.id, {
      kind: "KPI", title: "Leads", body: "42", sortOrder: 1,
      source: "Meta Graph API", attributionWindow: "7d click",
      lastSyncAt: "2026-12-09T00:00:00.000Z",
      figures: [{ metricSnapshotId: leads.row.id, displayedValue: 42 }],
    });
    await content.setReportVerdict(sa, "tenant-a", report.id, {
      verdict: "Leads grew steadily through December with stable CPL overall.",
      badNews: "One campaign underperformed and was paused mid-month for review.",
    });
    await content.transitionReport(sa, "tenant-a", report.id, "IN_REVIEW");
    await content.transitionReport(sa2, "tenant-a", report.id, "APPROVED");
    const published = await content.transitionReport(sa, "tenant-a", report.id, "PUBLISHED") as Row;
    expect(published.status).toBe("PUBLISHED");
    expect(published.publishedSnapshotHash).toMatch(/^[0-9a-f]{64}$/);
    const snapshot = published.publishedSnapshot as Row;
    expect((snapshot.report as Row).title).toBe("December report");
    expect(snapshot.sections).toHaveLength(1);
    expect((snapshot.sections as Row[])[0]).toMatchObject({ kind: "KPI", title: "Leads" });
    expect(fake.rows("report")[0].publishedSnapshotHash).toBe(published.publishedSnapshotHash);
    await expect(content.upsertReportSection(sa, "tenant-a", report.id, {
      kind: "SUMMARY", title: "Late edit", sortOrder: 2,
    })).rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
  });
});
