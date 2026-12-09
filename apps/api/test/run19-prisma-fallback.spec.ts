// Run19 Worker D — Prisma stale-client / raw-SQL fallback reduction
// (F-368, F-371, F-370, F-367); R32-C updated for F-368 RETIREMENT:
// delegate paths only for sequence/refund/payment/report, raw SQL
// remains only for the RLS-shape audit lock/head (fake raw tx models
// a real DB: $queryRawUnsafe present + current delegates present).
// Any regression to raw InvoiceSequence/PaymentRefund/Payment SQL
// throws "unmodelled raw" in this fake. NO real database is touched.
import {
  DbLifecycleFinanceService, financialYearOf,
} from "../src/domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type TxRunner, type WorkflowActor,
} from "../src/domain/db-workflow-repository";
import {
  auditChainTip, detectClient, isUniqueConflict,
} from "../src/domain/stale-client-adapter";

type Row = Record<string, unknown>;
const clone = <T>(v: T): T => {
  if (v instanceof Date) return new Date(v.getTime()) as T;
  if (Array.isArray(v)) return v.map((x) => clone(x)) as T;
  if (v !== null && typeof v === "object")
    return Object.fromEntries(Object.entries(v as Row).map(([k, x]) => [k, clone(x)])) as T;
  return v;
};
function matchWhere(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const val = row[key];
    if (cond !== null && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Row;
      if ("in" in c) return (c.in as unknown[]).includes(val);
      if ("lte" in c) return (val as Date) <= (c.lte as Date);
      return false;
    }
    if (val instanceof Date && cond instanceof Date) return val.getTime() === cond.getTime();
    return val === cond;
  });
}

class FakeDb {
  tables = new Map<string, Row[]>();
  private counter = 0;
  private tick = 0;
  rawCalls: Array<{ sql: string; params: unknown[] }> = [];
  sequence = new Map<string, number>();
  constructor(private readonly opts: { raw: boolean; run18Delegates: boolean }) {}
  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  seed(table: string, row: Row): Row {
    const r = { version: 1, createdAt: new Date("2026-12-01T00:00:00Z"), ...row };
    this.rows(table).push(r);
    return r;
  }
  private delegate(table: string) {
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
      // Run21: typed createMany (INSERT without RETURNING) is how
      // createOutbox writes on a real DB; the real stale client has
      // it, so the fake must too. Models the dedupeKey unique as a
      // Prisma P2002 (meta.target carries the column name).
      createMany: async ({ data }: { data: Row[] }) => {
        for (const item of data) {
          if (table === "outboxEvent" && item.dedupeKey
            && this.rows(table).some((r) => r.dedupeKey === item.dedupeKey)) {
            const err = new Error(
              "Unique constraint failed on the fields: (`dedupeKey`)",
            ) as Error & { code: string; meta: Row };
            err.code = "P2002";
            err.meta = { modelName: "OutboxEvent", target: ["dedupeKey"] };
            throw err;
          }
          this.rows(table).push(clone(item));
        }
        return { count: data.length };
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
            if (v !== null && typeof v === "object" && !(v instanceof Date) && "increment" in (v as Row))
              row[k] = (row[k] as number) + ((v as Row).increment as number);
            else row[k] = clone(v);
          }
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
  // Fake raw SQL: synchronous bodies model atomic counter increment /
  // advisory-lock serialisation closely enough for unit proof; SQL
  // shape + bound params are asserted by the tests.
  private async queryRaw(sql: string, ...params: unknown[]): Promise<unknown> {
    this.rawCalls.push({ sql, params });
    if (sql.includes("pg_advisory_xact_lock")) return [{ locked: null }];
    if (sql.includes("app_audit_chain_head()")) {
      // Run21: SECURITY DEFINER head function returns global tip only.
      const tip = auditChainTip(this.rows("auditLog") as never[]);
      return [{ head: tip ?? null }];
    }
    throw new Error(`unmodelled raw query: ${sql.slice(0, 80)}`);
  }
  private async executeRaw(sql: string, ...params: unknown[]): Promise<number> {
    this.rawCalls.push({ sql, params });
    // R32-C: no raw money SQL remains; a regression throws here.
    throw new Error(`unmodelled raw execute: ${sql.slice(0, 80)}`);
  }
  tx(): never {
    const names = [
      "lead", "proposal", "tenant", "clientAssignment", "clientContact",
      "businessUnit", "taxProfile", "contract", "retainer", "invoice",
      "payment", "costEntry", "approval", "approvalVersion", "report",
      "reportSection", "reportSectionFigure", "metricSnapshot", "outboxEvent", "f120Item", "auditLog",
      ...(this.opts.run18Delegates ? ["paymentRefund", "creditNote"] : []),
    ];
    const delegates: Row = Object.fromEntries(names.map((n) => [n, this.delegate(n)]));
    if (this.opts.run18Delegates) {
      delegates.invoiceSequence = {
        // Atomic in the fake (synchronous body): models the counter
        // row serialisation the delegate upsert gets on a real DB.
        upsert: async ({ where, create, update }: { where: Row; create: Row; update: Row }) => {
          const key = where.agencyKey_series_financialYear as Row;
          const existing = this.rows("invoiceSequence").find((r) =>
            r.agencyKey === key.agencyKey && r.series === key.series
            && r.financialYear === key.financialYear);
          if (!existing) {
            const row = { id: "seq-1", version: 1, ...clone(create) };
            this.rows("invoiceSequence").push(row);
            return clone(row);
          }
          existing.lastValue = (existing.lastValue as number)
            + ((update.lastValue as Row).increment as number);
          existing.version = (existing.version as number) + 1;
          return clone(existing);
        },
      };
    }
    if (this.opts.raw) {
      delegates.$queryRawUnsafe = (sql: string, ...p: unknown[]) => this.queryRaw(sql, ...p);
      delegates.$executeRawUnsafe = (sql: string, ...p: unknown[]) => this.executeRaw(sql, ...p);
    }
    return delegates as never;
  }
}

function harness(opts: { raw: boolean; run18Delegates: boolean }) {
  const fake = new FakeDb(opts);
  const runner: TxRunner = {
    scoped: async (_t, fn) => fn(fake.tx()),
    agency: async (fn) => fn(fake.tx()),
    system: async (fn) => fn(fake.tx()),
  };
  const repo = new WorkflowRepository(runner);
  const lf = new DbLifecycleFinanceService(repo, () => new Date("2026-12-09T00:00:00.000Z"));
  fake.seed("tenant", { id: "tenant-a", brandName: "A", legalName: "A", status: "ACTIVE" });
  fake.seed("tenant", { id: "tenant-b", brandName: "B", legalName: "B", status: "ACTIVE" });
  return { fake, repo, lf };
}
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const am: WorkflowActor = { id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: ["tenant-a"] };
const staleReal = () => harness({ raw: true, run18Delegates: true }); // R32-C: real-DB shape, current client

describe("tx detection (F-368 retired)", () => {
  it("classifies real-db (raw surface) vs fake; delegate presence is separate", () => {
    const raw = { $queryRawUnsafe: async () => [], $executeRawUnsafe: async () => 0 };
    expect(detectClient({ ...raw })).toMatchObject({ kind: "real-db" });
    expect(detectClient({ ...raw }).raw).not.toBeNull();
    expect(detectClient({})).toEqual({ kind: "fake", raw: null });
  });

  it("unique-conflict detection honours the needle", () => {
    expect(isUniqueConflict({ code: "P2002", meta: { target: ["dedupeKey"] } }, "dedupeKey")).toBe(true);
    expect(isUniqueConflict({ code: "P2002", meta: { target: ["number"] } }, "dedupeKey")).toBe(false);
    expect(isUniqueConflict(new Error("connection reset"), "dedupeKey")).toBe(false);
    expect(isUniqueConflict(null)).toBe(false);
  });
});

describe("invoice sequence delegate counter (real-DB shape, F-368 retired)", () => {
  it("allocates agency-wide gap-free numbers via delegate counter upsert, zero raw SQL", async () => {
    const { lf, fake } = staleReal();
    const a = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    const b = await lf.createInvoice(sa, "tenant-b", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    expect([a.number, b.number]).toEqual(["INV/26-27/0001", "INV/26-27/0002"]);
    expect(fake.rawCalls.some((c) => c.sql.includes("InvoiceSequence"))).toBe(false);
    expect(fake.rows("invoiceSequence")).toHaveLength(1);
    expect(fake.rows("invoiceSequence")[0]).toMatchObject({
      agencyKey: "agency", series: "INV", financialYear: "2026-27", lastValue: 2 });
    // provenance columns persisted on the delegate path
    expect(fake.rows("invoice")[0]).toMatchObject({
      series: "INV", financialYear: "2026-27", sequenceValue: 1 });
    const audit = fake.rows("auditLog").filter((r) => r.action === "invoice.create");
    expect(JSON.stringify(audit)).not.toContain("raw_counter_stale_client");
  });

  it("concurrent creations stay unique + gap-free on the delegate counter", async () => {
    const { lf } = staleReal();
    const invoices = await Promise.all(Array.from({ length: 8 }, (_, i) =>
      lf.createInvoice(sa, i % 2 ? "tenant-a" : "tenant-b", {
        basePaise: 1000 + i, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
        idempotencyKey: `raw-conc-${i}`,
      })));
    expect(invoices.map((i) => i.number).sort()).toEqual(
      Array.from({ length: 8 }, (_, i) => `INV/26-27/${String(i + 1).padStart(4, "0")}`));
  });

  it("caller number rejected on retainer generation too, incl. null", async () => {
    const { lf } = staleReal();
    await expect(lf.generateRetainerInvoice(sa, "tenant-a", "ret-1", {
      periodKey: "2026-12", number: "X-1", dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    })).rejects.toMatchObject({ reason: "CALLER_INVOICE_NUMBER" });
    await expect(lf.createInvoice(sa, "tenant-a", {
      number: null as never, basePaise: 1000,
      dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    })).rejects.toMatchObject({ reason: "CALLER_INVOICE_NUMBER" });
  });
});

describe("refund via delegate (history + required key, F-368 retired)", () => {
  async function paid() {
    const h = staleReal();
    const invoice = await h.lf.createInvoice(sa, "tenant-a", {
      basePaise: 100000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    await h.lf.issueInvoice(sa, "tenant-a", invoice.id);
    await h.lf.sendInvoice(sa, "tenant-a", invoice.id);
    const { payment } = await h.lf.recordPayment(sa, "tenant-a", invoice.id, {
      amountPaise: 118000, provider: "bank", providerPaymentId: "pay-1",
    });
    return { ...h, invoice, payment };
  }

  it("partial refund persists via delegate append; replay is a no-op; keyless/blank rejected", async () => {
    const { lf, fake, payment } = await paid();
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 1000))
      .rejects.toMatchObject({ reason: "REFUND_IDEMPOTENCY_REQUIRED" });
    await expect(lf.refundPayment(sa, "tenant-a", payment.id, 1000, { idempotencyKey: "  " }))
      .rejects.toMatchObject({ reason: "REFUND_IDEMPOTENCY_REQUIRED" });
    const partial = await lf.refundPayment(sa, "tenant-a", payment.id, 18000,
      { idempotencyKey: "rk-1" }) as Row;
    expect(partial).toMatchObject({ status: "PARTIALLY_REFUNDED", refundedPaise: 18000 });
    expect(fake.rows("paymentRefund")).toHaveLength(1);
    expect(fake.rows("paymentRefund")[0]).toMatchObject({
      tenantId: "tenant-a", paymentId: payment.id, amountPaise: 18000, idempotencyKey: "rk-1",
    });
    // delegate lookup: zero raw PaymentRefund SQL (F-368 retired)
    expect(fake.rawCalls.some((c) => c.sql.includes("PaymentRefund"))).toBe(false);
    const replay = await lf.refundPayment(sa, "tenant-a", payment.id, 18000,
      { idempotencyKey: "rk-1" }) as Row;
    expect(replay.refundedPaise).toBe(18000);
    expect(fake.rows("paymentRefund")).toHaveLength(1); // money moved once
    // providerRefundId alone also satisfies the requirement
    const byProvider = await lf.refundPayment(sa, "tenant-a", payment.id, 2000,
      { providerRefundId: "rfnd_9" }) as Row;
    expect(byProvider.refundedPaise).toBe(20000);
  });

  it("refund fails closed BEFORE mutating when history is unavailable", async () => {
    const { lf, fake } = harness({ raw: false, run18Delegates: false });
    fake.seed("invoice", {
      id: "inv-1", tenantId: "tenant-a", number: "INV/26-27/0001",
      baseAmountPaise: 100000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0,
      totalPaise: 118000, status: "PAID", dueDate: new Date("2026-12-20T00:00:00Z"),
    });
    fake.seed("payment", {
      id: "pay-1", tenantId: "tenant-a", invoiceId: "inv-1", provider: "bank",
      amountPaise: 118000, refundedPaise: 0, status: "CAPTURED",
      capturedAt: new Date("2026-12-05T00:00:00Z"),
    });
    await expect(lf.refundPayment(sa, "tenant-a", "pay-1", 1000, { idempotencyKey: "k" }))
      .rejects.toMatchObject({ reason: "STALE_CLIENT_UNAVAILABLE" });
    expect(fake.rows("payment")[0]).toMatchObject({ status: "CAPTURED", refundedPaise: 0, version: 1 });
  });
});

describe("audit chain serialisation (F-371)", () => {
  it("tip selection ignores createdAt ties and picks the unreferenced head", () => {
    const t = new Date("2026-12-09T00:00:00Z");
    // A->B chain plus same-timestamp rows: ORDER BY createdAt DESC
    // could pick A and reuse prevHash=null/A; tip must be B.
    expect(auditChainTip([
      { entryHash: "aaa", prevHash: null, createdAt: t },
      { entryHash: "bbb", prevHash: "aaa", createdAt: t },
    ])).toBe("bbb");
    expect(auditChainTip([])).toBeNull();
    // pre-existing fork: deterministic latest tip, orphan not repaired
    expect(auditChainTip([
      { entryHash: "aaa", prevHash: null, createdAt: t },
      { entryHash: "bbb", prevHash: "aaa", createdAt: t },
      { entryHash: "ccc", prevHash: "aaa", createdAt: new Date(t.getTime() + 1000) },
    ])).toBe("ccc");
  });

  it("20 parallel fake appends form one chain, no prevHash reuse", async () => {
    const { fake, repo } = harness({ raw: false, run18Delegates: true });
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      repo.runner.scoped(null, (tx) => repo.appendAudit(tx, sa, `test.${i}`, {
        targetType: "Test", targetId: `t-${i}`,
      }))));
    const rows = fake.rows("auditLog");
    expect(rows).toHaveLength(20);
    const prevs = rows.map((r) => r.prevHash);
    expect(new Set(prevs).size).toBe(20); // genesis null once, rest unique
    const hashes = new Set(rows.map((r) => r.entryHash));
    for (const r of rows)
      if (r.prevHash !== null) expect(hashes.has(r.prevHash as string)).toBe(true);
  });

  it("fake append retries on entryHash unique conflict, re-reading the tip", async () => {
    const { repo } = harness({ raw: false, run18Delegates: true });
    let creates = 0;
    const stored: Row[] = [];
    const tx = {
      auditLog: {
        findMany: async () => clone(stored),
        create: async ({ data }: { data: Row }) => {
          creates += 1;
          if (creates === 1) {
            const err = new Error("Unique constraint failed on entryHash") as Error & { code: string };
            err.code = "P2002";
            throw err;
          }
          stored.push(clone(data));
          return clone(data);
        },
      },
    };
    await repo.appendAudit(tx as never, sa, "test.retry", { targetType: "T", targetId: "1" });
    expect(creates).toBe(2);
    expect(stored).toHaveLength(1);
  });

  it("raw append takes advisory xact lock before chain-head query", async () => {
    const { fake, repo } = staleReal();
    await repo.runner.scoped(null, (tx) =>
      repo.appendAudit(tx, sa, "test.raw", { targetType: "T", targetId: "1" }));
    await repo.runner.scoped(null, (tx) =>
      repo.appendAudit(tx, sa, "test.raw2", { targetType: "T", targetId: "2" }));
    const sqls = fake.rawCalls.map((c) => c.sql);
    const lockIdx = sqls.findIndex((s) => s.includes("pg_advisory_xact_lock(hashtext($1))"));
    const tipIdx = sqls.findIndex((s) => s.includes("app_audit_chain_head()"));
    expect(lockIdx).toBeGreaterThanOrEqual(0);
    expect(tipIdx).toBeGreaterThan(lockIdx);
    expect(sqls[tipIdx]).toContain("app_audit_chain_head() AS head");
    const rows = fake.rows("auditLog");
    expect(rows[0].prevHash).toBeNull();
    expect(rows[1].prevHash).toBe(rows[0].entryHash);
  });

  it("head-read failure fails closed, never resets to genesis", async () => {
    const { repo } = harness({ raw: false, run18Delegates: true });
    const tx = {
      auditLog: {
        findMany: async () => { throw new Error("read denied"); },
        create: async () => { throw new Error("must not create"); },
      },
    };
    await expect(repo.appendAudit(tx as never, sa, "test.x", { targetType: "T", targetId: "1" }))
      .rejects.toThrow("read denied");
  });
});

describe("outbox blind dedupe (F-370) + AM convert alignment (F-367)", () => {
  it("blind replay (SELECT-invisible, unique on insert) is a no-op duplicate", async () => {
    const { fake, repo } = staleReal();
    const data = {
      tenantId: "tenant-a", aggregateType: "Approval", aggregateId: "a1",
      eventType: "APPROVAL_REQUESTED", dedupeKey: "approval:a1:v1:requested",
      payload: { x: 1 } as never, status: "PENDING" as const, availableAt: new Date(),
    };
    const first = await repo.runner.scoped("tenant-a", (tx) => repo.enqueueOutboxDeduped(tx, data));
    expect(first).toEqual({ duplicate: false });
    // Run21: the insert went through typed createMany, zero raw SQL.
    expect(fake.rawCalls.some((c) => c.sql.includes("OutboxEvent"))).toBe(false);
    expect(fake.rows("outboxEvent")).toHaveLength(1);
    expect(fake.rows("outboxEvent")[0]).toMatchObject({
      tenantId: "tenant-a", dedupeKey: data.dedupeKey, attempts: 0, status: "PENDING",
    });
    // Simulate SA-only SELECT: delegate find sees nothing (blind),
    // createMany insert hits the dedupeKey unique (P2002) — no throw.
    fake.rows("outboxEvent").length = 0;
    fake.seed("outboxEvent", { id: "hidden", dedupeKey: data.dedupeKey });
    const blindTx = fake.tx() as Row;
    (blindTx.outboxEvent as Row).findFirst = async () => null;
    const second = await repo.enqueueOutboxDeduped(blindTx as never, data);
    expect(second).toEqual({ duplicate: true });
  });

  it("AM convert refused in service (RLS admits SA/Admin only), no writes", async () => {
    const { lf, fake } = staleReal();
    fake.seed("lead", {
      id: "lead-1", contactName: "C", source: "form", niche: "OTHER",
      stage: "SIGNED_CONTRACT", ownerId: "am-1", tenantId: null,
    });
    await expect(lf.convertLeadToClient(am, "lead-1", {
      clientName: "Client", accountManagerId: "am-1",
      signatureProof: { provider: "esign", providerRef: "ref", verifiedAt: "2026-12-09T00:00:00Z" },
    })).rejects.toMatchObject({ code: "forbidden", reason: "CONVERT_ROLE" });
    expect(fake.rows("tenant")).toHaveLength(2); // seeds only
  });
});

describe("financial year IST boundary", () => {
  it("Apr 1 00:00 IST starts the new FY; Mar 31 23:59 IST stays prior", () => {
    // 2027-03-31T18:30Z = Apr 1 00:00 IST
    expect(financialYearOf(new Date("2027-03-31T18:29:59Z"))).toBe("2026-27");
    expect(financialYearOf(new Date("2027-03-31T18:30:00Z"))).toBe("2027-28");
    expect(financialYearOf(new Date("2026-12-09T00:00:00Z"))).toBe("2026-27");
    expect(financialYearOf(new Date("2027-02-01T00:00:00Z"))).toBe("2026-27");
  });
});
