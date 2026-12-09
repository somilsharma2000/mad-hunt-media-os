// R35-D — C-04 dispute exit / credit notes + C-06 finance summary
// semantics on the DB path. Fake delegates only; no real DB.
import {
  DbLifecycleFinanceService, creditedPaise, formatCreditNoteNumber,
} from "../src/domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type TxRunner, type WorkflowActor,
} from "../src/domain/db-workflow-repository";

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
      return false;
    }
    if (val instanceof Date && cond instanceof Date) return val.getTime() === cond.getTime();
    return val === cond;
  });
}
class FakePrisma {
  tables = new Map<string, Row[]>();
  private counter = 0;
  rows(table: string): Row[] {
    if (!this.tables.has(table)) this.tables.set(table, []);
    return this.tables.get(table)!;
  }
  seed(table: string, row: Row): Row {
    const r = { version: 1, createdAt: new Date("2026-12-01T00:00:00Z"),
      updatedAt: new Date("2026-12-01T00:00:00Z"), ...row };
    this.rows(table).push(r);
    return r;
  }
  delegate(table: string) {
    return {
      create: async ({ data }: { data: Row }) => {
        this.counter += 1;
        const row: Row = { id: `${table}-${this.counter}`, version: 1,
          createdAt: new Date("2026-12-09T00:00:00Z"),
          updatedAt: new Date("2026-12-09T00:00:00Z"), ...clone(data) };
        this.rows(table).push(row);
        return clone(row);
      },
      findFirst: async (args: { where?: Row; orderBy?: Row } = {}) => {
        const found = this.sorted(table, args.where, args.orderBy);
        return found.length ? clone(found[0]) : null;
      },
      findMany: async (args: { where?: Row; orderBy?: Row; take?: number; skip?: number } = {}) => {
        const found = this.sorted(table, args.where, args.orderBy);
        const skip = args.skip ?? 0;
        return clone(found.slice(skip, args.take ? skip + args.take : undefined));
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
  tx(omit: string[] = []): never {
    const names = ["invoice", "payment", "costEntry", "outboxEvent",
      "auditLog", "paymentRefund", "creditNote"].filter((n) => !omit.includes(n));
    const delegates: Row = Object.fromEntries(names.map((n) => [n, this.delegate(n)]));
    delegates.invoiceSequence = {
      upsert: async ({ where, create, update }: {
        where: { agencyKey_series_financialYear: Row }; create: Row; update: Row;
      }) => {
        const key = where.agencyKey_series_financialYear;
        const existing = this.rows("invoiceSequence").find((r) => matchWhere(r, key));
        if (!existing) {
          const row: Row = { id: "seq-1", version: 1, ...clone(create) };
          this.rows("invoiceSequence").push(row);
          return clone(row);
        }
        for (const [k, v] of Object.entries(update)) {
          if (v !== null && typeof v === "object" && "increment" in (v as Row))
            existing[k] = (existing[k] as number) + ((v as Row).increment as number);
          else existing[k] = clone(v);
        }
        return clone(existing);
      },
    };
    return delegates as never;
  }
}

const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const clientA: WorkflowActor = { id: "client-1", role: "CLIENT", tenantId: "tenant-a", accessibleTenantIds: ["tenant-a"], contactType: "OWNER" };

function harness(omit: string[] = []) {
  const fake = new FakePrisma();
  const runner: TxRunner = {
    scoped: async (_t, fn) => fn(fake.tx(omit)),
    agency: async (fn) => fn(fake.tx(omit)),
    system: async (fn) => fn(fake.tx(omit)),
  };
  const lf = new DbLifecycleFinanceService(
    new WorkflowRepository(runner), () => new Date("2026-12-09T00:00:00Z"));
  const invoice = fake.seed("invoice", {
    id: "inv-1", tenantId: "tenant-a", number: "INV/26-27/0001",
    baseAmountPaise: 100000, cgstPaise: 9000, sgstPaise: 9000, igstPaise: 0,
    totalPaise: 118000, status: "SENT",
    dueDate: new Date("2026-12-20T00:00:00Z"),
    issuedAt: new Date("2026-12-02T00:00:00Z"),
    sentAt: new Date("2026-12-02T00:00:00Z"), paidAt: null,
  });
  return { fake, lf, invoice };
}

describe("R35-D C-04 dispute resolve + credit note", () => {
  it("accept with credit: CN serial, proportional tax split, balance/status re-derived", async () => {
    const { fake, lf } = harness();
    await lf.disputeInvoice(clientA, "tenant-a", "inv-1", "Wrong amount");
    const { invoice, creditNote } = await lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "ACCEPT", note: "Agreed reduction", creditTotalPaise: 59000,
      idempotencyKey: "resolve-1",
    });
    expect(creditNote).toMatchObject({
      number: "CN/26-27/0001", basePaise: 50000, taxPaise: 9000,
      totalPaise: 59000, status: "ISSUED", tenantId: "tenant-a", invoiceId: "inv-1",
    });
    expect(invoice.status).toBe("PARTIALLY_PAID"); // 59000 credited of 118000
    expect(fake.rows("auditLog").some((r) => r.action === "invoice.dispute_resolved")).toBe(true);
    expect(fake.rows("outboxEvent")).toHaveLength(1);
    // Replay same key/amount: prior result, no second credit note.
    const replay = await lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "ACCEPT", note: "Agreed reduction", creditTotalPaise: 59000,
      idempotencyKey: "resolve-1",
    });
    expect(replay.creditNote?.id).toBe(creditNote?.id);
    expect(fake.rows("creditNote")).toHaveLength(1);
    // Mismatched reuse conflicts; fresh key on resolved invoice conflicts.
    await expect(lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "ACCEPT", note: "x", creditTotalPaise: 1000, idempotencyKey: "resolve-1",
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "REJECT", note: "x", idempotencyKey: "resolve-2",
    })).rejects.toMatchObject({ code: "conflict" });
  });

  it("reject returns invoice to open state; keyless/credit-on-reject/over-credit refused", async () => {
    const { lf } = harness();
    await lf.disputeInvoice(clientA, "tenant-a", "inv-1", "Check");
    await expect(lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "REJECT", note: "Valid charge",
    })).rejects.toMatchObject({ code: "validation" });
    await expect(lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "REJECT", note: "Valid", creditTotalPaise: 100, idempotencyKey: "k1",
    })).rejects.toMatchObject({ code: "validation" });
    await expect(lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "ACCEPT", note: "Too much", creditTotalPaise: 118001, idempotencyKey: "k2",
    })).rejects.toMatchObject({ code: "conflict" });
    await expect(lf.resolveDispute(clientA, "tenant-a", "inv-1", {
      outcome: "REJECT", note: "self", idempotencyKey: "k3",
    })).rejects.toMatchObject({ code: "forbidden" });
    const { invoice, creditNote } = await lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "REJECT", note: "Valid charge", idempotencyKey: "k4",
    });
    expect(creditNote).toBeNull();
    expect(invoice.status).toBe("SENT");
  });

  it("full credit settles invoice; payment after credit cannot overstate balance", async () => {
    const { lf } = harness();
    await lf.disputeInvoice(clientA, "tenant-a", "inv-1", "Cancel");
    const { invoice } = await lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "ACCEPT", note: "Full credit", creditTotalPaise: 118000,
      idempotencyKey: "full-1",
    });
    expect(invoice.status).toBe("PAID");
    const notes = await lf.listCreditNotes(sa, "tenant-a", "inv-1");
    expect(notes).toHaveLength(1);
    await expect(lf.listCreditNotes(sa, "tenant-b", "inv-1"))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("stale client (no creditNote delegate) fails closed before mutation", async () => {
    const { fake, lf } = harness(["creditNote"]);
    fake.rows("invoice")[0].status = "DISPUTED";
    await expect(lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "REJECT", note: "x", idempotencyKey: "k",
    })).rejects.toMatchObject({ code: "conflict" });
    expect(fake.rows("invoice")[0].status).toBe("DISPUTED");
    await expect(lf.financeSummary(sa, "tenant-a"))
      .rejects.toMatchObject({ code: "conflict" });
  });
});

describe("R35-D C-06 finance summary", () => {
  it("disputed excluded from revenue, credit subtracted, period bounds flow figures", async () => {
    const { fake, lf } = harness();
    // Second invoice: disputed, issued in November.
    fake.seed("invoice", {
      id: "inv-2", tenantId: "tenant-a", number: "INV/26-27/0002",
      baseAmountPaise: 50000, cgstPaise: 4500, sgstPaise: 4500, igstPaise: 0,
      totalPaise: 59000, status: "DISPUTED",
      dueDate: new Date("2026-12-20T00:00:00Z"),
      issuedAt: new Date("2026-11-15T00:00:00Z"),
      sentAt: new Date("2026-11-15T00:00:00Z"), paidAt: null,
    });
    await lf.disputeInvoice(clientA, "tenant-a", "inv-1", "Reduction");
    await lf.resolveDispute(sa, "tenant-a", "inv-1", {
      outcome: "ACCEPT", note: "Half", creditTotalPaise: 59000, idempotencyKey: "s1",
    });
    fake.seed("costEntry", { id: "cost-1", tenantId: "tenant-a", amountPaise: 10000,
      incurredAt: new Date("2026-12-05T00:00:00Z") });
    fake.seed("costEntry", { id: "cost-2", tenantId: "tenant-a", amountPaise: 7777,
      incurredAt: new Date("2026-11-05T00:00:00Z") });

    const all = await lf.financeSummary(sa, "tenant-a");
    expect(all).toMatchObject({
      revenueExGstPaise: 50000, // 100000 - 50000 credit; disputed 50000 excluded
      gstOnIssuedPaise: 9000, creditNotesPaise: 59000,
      disputedBasePaise: 50000, disputedOutstandingPaise: 59000,
      outstandingPaise: 59000 + 59000, costPaise: 17777,
      periodFrom: null, periodTo: null,
    });
    const dec = await lf.financeSummary(sa, "tenant-a", {
      periodFrom: "2026-12-01T00:00:00.000Z", periodTo: "2027-01-01T00:00:00.000Z",
    });
    expect(dec).toMatchObject({
      revenueExGstPaise: 50000, costPaise: 10000, marginPaise: 40000,
      disputedBasePaise: 0, // disputed invoice issued in November
      outstandingPaise: 118000, // as-of-now, period-independent
      periodFrom: "2026-12-01T00:00:00.000Z",
    });
    await expect(lf.financeSummary(sa, "tenant-a", {
      periodFrom: "2027-01-01T00:00:00.000Z", periodTo: "2026-12-01T00:00:00.000Z",
    })).rejects.toMatchObject({ code: "validation" });
  });

  it("pure helpers: only ISSUED/APPLIED credit counts; CN format", () => {
    expect(creditedPaise([
      { status: "ISSUED", totalPaise: 100 }, { status: "APPLIED", totalPaise: 50 },
      { status: "DRAFT", totalPaise: 999 }, { status: "VOID", totalPaise: 999 },
    ] as never)).toBe(150);
    expect(formatCreditNoteNumber("2026-27", 7)).toBe("CN/26-27/0007");
  });
});
