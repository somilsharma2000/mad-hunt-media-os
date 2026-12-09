// Run17 Track D — DB-backed workflow persistence tests.
// Fake/injected Prisma delegates + fake TxRunner: NO real database is
// touched. The fake implements only the delegate surface the repository
// uses (create/findFirst/findMany/updateMany/count, where equality/in/
// lte/gte, orderBy, take, version increment) so tenant-scoping in WHERE
// and OCC updateMany guards are genuinely exercised. RLS/real-DB proof
// remains NOT-RUN (see run17 persistence report).
import { DbContentWorkflowService } from "../src/domain/db-content-workflow.service";
import { DbLifecycleFinanceService } from "../src/domain/db-lifecycle-finance.service";
import {
  WorkflowRepository, type TxRunner, type WorkflowActor,
} from "../src/domain/db-workflow-repository";

type Row = Record<string, unknown>;
// structuredClone under Jest's VM realms breaks `instanceof Date`, so
// clone manually preserving Dates.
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
          id: `${table}-${this.counter}`, version: 1, attempts: 0,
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
    // Run19: complete fake — invoiceSequence/paymentRefund delegates
    // included. A delegate-absent fake now fails closed (the max+1
    // fallback and silent refund-history skip are deleted, F-368).
    const names = [
      "lead", "proposal", "tenant", "clientAssignment", "clientContact",
      "businessUnit", "taxProfile", "contract", "retainer", "invoice",
      "payment", "costEntry", "approval", "approvalVersion", "report",
      "reportSection", "reportSectionFigure", "metricSnapshot", "outboxEvent", "f120Item", "auditLog",
      "paymentRefund", "user", "creditNote",
    ];
    const delegates: Row = Object.fromEntries(names.map((n) => [n, this.delegate(n)]));
    delegates.invoiceSequence = {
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
    return delegates as never;
  }
}

const NOW = new Date("2026-12-09T00:00:00.000Z");
function harness() {
  const fake = new FakePrisma();
  const scopes: string[] = [];
  const runner: TxRunner = {
    scoped: async (tenantId, fn) => { scopes.push(`scoped:${tenantId}`); return fn(fake.tx()); },
    agency: async (fn) => { scopes.push("agency"); return fn(fake.tx()); },
    system: async (fn) => { scopes.push("system"); return fn(fake.tx()); },
  };
  const repo = new WorkflowRepository(runner);
  const now = () => new Date(NOW);
  fake.seed("tenant", { id: "tenant-a", brandName: "Client A", legalName: "Client A", status: "ACTIVE", currency: "INR", timezone: "Asia/Kolkata" });
  fake.seed("tenant", { id: "tenant-b", brandName: "Client B", legalName: "Client B", status: "ACTIVE", currency: "INR", timezone: "Asia/Kolkata" });
  // R25-B: conversion + ACTIVE gate require an active, identity-linked AM.
  fake.seed("user", { id: "am-1", role: "ACCOUNT_MANAGER", isActive: true, keycloakId: "kc-am-1" });
  return {
    fake, scopes,
    lf: new DbLifecycleFinanceService(repo, now),
    content: new DbContentWorkflowService(repo, now),
  };
}
const sa: WorkflowActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const admin: WorkflowActor = { id: "admin-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null };
const amA: WorkflowActor = { id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: ["tenant-a"], assignedTenantIds: ["tenant-a"] };
const amB: WorkflowActor = { id: "am-2", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: ["tenant-b"] };
const teamA: WorkflowActor = { id: "team-1", role: "TEAM", tenantId: null, accessibleTenantIds: ["tenant-a"], assignedTenantIds: ["tenant-a"] };
const clientA: WorkflowActor = { id: "client-a-user", role: "CLIENT", tenantId: "tenant-a", accessibleTenantIds: ["tenant-a"], contactType: "OWNER" };
const clientB: WorkflowActor = { id: "client-b-user", role: "CLIENT", tenantId: "tenant-b", accessibleTenantIds: ["tenant-b"] };
const proof = { provider: "esign-test", providerRef: "ref-1", verifiedAt: "2026-12-09T00:00:00.000Z" };

describe("lifecycle persistence", () => {
  it("AM lead is own-pipeline only; stage skipping and stale version denied", async () => {
    const { lf } = harness();
    const lead = await lf.createLead(amA, { contactName: "Lead One", source: "form", niche: "GYM_FITNESS" });
    expect(lead.ownerId).toBe("am-1");
    expect(await lf.listLeads(amB)).toEqual([]);
    await expect(lf.moveLead(amB, lead.id, "DISCOVERY")).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.moveLead(amA, lead.id, "PROPOSAL")).rejects.toMatchObject({ code: "conflict" });
    await expect(lf.moveLead(amA, lead.id, "DISCOVERY", { expectedVersion: 99 }))
      .rejects.toMatchObject({ code: "conflict", reason: "STALE_VERSION" });
    const moved = await lf.moveLead(amA, lead.id, "DISCOVERY", { expectedVersion: 1 });
    expect(moved).toMatchObject({ stage: "DISCOVERY", version: 2 });
  });

  it("SIGNED_CONTRACT needs accepted proposal; conversion is atomic + idempotent", async () => {
    const { lf, fake } = harness();
    const lead = await lf.createLead(sa, { contactName: "Lead Two", source: "WhatsApp", niche: "OTHER", ownerId: "am-1" });
    await lf.moveLead(sa, lead.id, "DISCOVERY");
    await lf.moveLead(sa, lead.id, "PROPOSAL");
    await expect(lf.moveLead(sa, lead.id, "SIGNED_CONTRACT")).rejects.toMatchObject({ reason: "GATE_PROPOSAL" });
    const proposal = await lf.createProposal(sa, lead.id, { title: "Retainer proposal", amountPaise: 100000 });
    await lf.transitionProposal(sa, proposal.id, "SENT");
    await lf.transitionProposal(sa, proposal.id, "ACCEPTED");
    await lf.moveLead(sa, lead.id, "SIGNED_CONTRACT");
    await expect(lf.convertLeadToClient(sa, lead.id, {
      clientName: "New Client", accountManagerId: "am-1",
      signatureProof: { provider: "", providerRef: "", verifiedAt: "" },
    })).rejects.toMatchObject({ reason: "GATE_SIGNATURE" });
    const tenant = await lf.convertLeadToClient(sa, lead.id, {
      clientName: "New Client", accountManagerId: "am-1", signatureProof: proof,
    });
    expect(tenant.status).toBe("ONBOARDING");
    const replay = await lf.convertLeadToClient(sa, lead.id, {
      clientName: "New Client", accountManagerId: "am-1", signatureProof: proof,
    });
    expect(replay.id).toBe(tenant.id);
    expect(fake.rows("tenant").filter((t) => t.brandName === "New Client")).toHaveLength(1);
    expect(fake.rows("clientAssignment")).toHaveLength(1);
    expect(fake.rows("auditLog").some((a) => a.action === "lead.convert")).toBe(true);
    expect(fake.rows("outboxEvent").some((e) => e.eventType === "CLIENT_ONBOARDING_STARTED")).toBe(true);
  });

  it("ACTIVE gate derives from real onboarding rows, not flags", async () => {
    const { lf, fake } = harness();
    fake.seed("tenant", { id: "tenant-new", brandName: "New", legalName: "New", status: "ONBOARDING" });
    await expect(lf.transitionClient(admin, "tenant-new", "ACTIVE"))
      .rejects.toMatchObject({ reason: "GATE_ONBOARDING" });
    await expect(lf.transitionClient(amA, "tenant-new", "ACTIVE")).rejects.toMatchObject({ code: "forbidden" });
    fake.seed("clientContact", { id: "cc-1", tenantId: "tenant-new", name: "Contact", isActive: true });
    fake.seed("businessUnit", { id: "bu-1", tenantId: "tenant-new", name: "Main", niche: "OTHER", headlineKpi: "Leads" });
    fake.seed("taxProfile", { id: "tp-1", tenantId: "tenant-new", ownerType: "CLIENT" });
    fake.seed("contract", { id: "ct-1", tenantId: "tenant-new", status: "SIGNED" });
    fake.seed("clientAssignment", { id: "ca-1", tenantId: "tenant-new", userId: "am-1", kind: "ACCOUNT_MANAGER", unassignedAt: null });
    const active = await lf.transitionClient(admin, "tenant-new", "ACTIVE");
    expect(active.status).toBe("ACTIVE");
    await expect(lf.transitionClient(sa, "tenant-new", "ONBOARDING"))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
    // cross-client read is opaque
    await expect(lf.getClient(clientB, "tenant-a")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("finance persistence", () => {
  async function invoiced() {
    const h = harness();
    const retainer = await h.lf.createRetainer(sa, "tenant-a", {
      amountPaise: 100000, billingCycle: "MONTHLY", startDate: "2026-12-01T00:00:00.000Z",
    });
    await h.lf.transitionRetainer(sa, "tenant-a", retainer.id, "ACTIVE");
    const invoice = await h.lf.generateRetainerInvoice(sa, "tenant-a", retainer.id, {
      periodKey: "2026-12", dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    return { ...h, retainer, invoice };
  }

  it("retainer invoice generation is period-idempotent with GST math", async () => {
    const { lf, retainer, invoice, scopes } = await invoiced();
    expect(invoice).toMatchObject({ baseAmountPaise: 100000, cgstPaise: 9000, sgstPaise: 9000, totalPaise: 118000, status: "DRAFT" });
    const again = await lf.generateRetainerInvoice(sa, "tenant-a", retainer.id, {
      periodKey: "2026-12", dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    });
    expect(again.id).toBe(invoice.id);
    expect(scopes).toContain("scoped:tenant-a");
  });

  it("invoice idempotency replay must match payload; voided period cannot regenerate", async () => {
    const { lf, retainer, invoice } = await invoiced();
    const manual = await lf.createInvoice(sa, "tenant-a", {
      basePaise: 5000, dueDate: "2026-12-20T00:00:00.000Z",
      interState: true, idempotencyKey: "manual-1",
    });
    expect((await lf.createInvoice(sa, "tenant-a", {
      basePaise: 5000, dueDate: "2026-12-20T00:00:00.000Z",
      interState: true, idempotencyKey: "manual-1",
    })).id).toBe(manual.id);
    await expect(lf.createInvoice(sa, "tenant-a", {
      basePaise: 6000, dueDate: "2026-12-20T00:00:00.000Z",
      interState: true, idempotencyKey: "manual-1",
    })).rejects.toMatchObject({ reason: "IDEMPOTENCY_CONFLICT" });
    await lf.voidInvoice(sa, "tenant-a", invoice.id, "wrong period");
    await expect(lf.generateRetainerInvoice(sa, "tenant-a", retainer.id, {
      periodKey: "2026-12", dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    })).rejects.toMatchObject({ reason: "VOID_PERIOD" });
  });

  it("Admin zero money, AM assigned-only, client draft-invisible + cross-client opaque", async () => {
    const { lf, invoice } = await invoiced();
    await expect(lf.getInvoice(admin, "tenant-a", invoice.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.listInvoices(admin, "tenant-a")).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.financeSummary(admin, "tenant-a")).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.getInvoice(amB, "tenant-a", invoice.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.getInvoice(clientA, "tenant-a", invoice.id)).rejects.toMatchObject({ code: "not_found" }); // DRAFT
    expect((await lf.getInvoice(amA, "tenant-a", invoice.id)).id).toBe(invoice.id);
    await lf.issueInvoice(sa, "tenant-a", invoice.id);
    await lf.sendInvoice(sa, "tenant-a", invoice.id);
    expect((await lf.getInvoice(clientA, "tenant-a", invoice.id)).status).toBe("SENT");
    await expect(lf.getInvoice(clientB, "tenant-a", invoice.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(lf.createInvoice(admin, "tenant-a", {
      basePaise: 1000, dueDate: "2026-12-20T00:00:00.000Z", interState: false,
    })).rejects.toMatchObject({ code: "forbidden" });
  });

  it("payment allocation: partial -> paid, replay idempotent, conflict on reuse, overpay unallocated", async () => {
    const { lf, invoice, fake } = await invoiced();
    await lf.issueInvoice(sa, "tenant-a", invoice.id);
    await lf.sendInvoice(sa, "tenant-a", invoice.id);
    const p1 = await lf.recordPayment(sa, "tenant-a", invoice.id, {
      amountPaise: 50000, provider: "razorpay", providerPaymentId: "pay_1",
    });
    expect(p1.invoice.status).toBe("PARTIALLY_PAID");
    const replay = await lf.recordPayment(sa, "tenant-a", invoice.id, {
      amountPaise: 50000, provider: "razorpay", providerPaymentId: "pay_1",
    });
    expect(replay.payment.id).toBe(p1.payment.id);
    expect(fake.rows("payment")).toHaveLength(1);
    await expect(lf.recordPayment(sa, "tenant-a", invoice.id, {
      amountPaise: 51000, provider: "razorpay", providerPaymentId: "pay_1",
    })).rejects.toMatchObject({ reason: "PAYMENT_ID_CONFLICT" });
    const p2 = await lf.recordPayment(sa, "tenant-a", invoice.id, {
      amountPaise: 70000, provider: "razorpay", providerPaymentId: "pay_2",
    });
    expect(p2.invoice.status).toBe("PAID");
    expect(p2.invoice.paidAt).not.toBeNull();
    expect(p2.unallocatedPaise).toBe(2000);
    await expect(lf.voidInvoice(sa, "tenant-a", invoice.id, "mistake"))
      .rejects.toMatchObject({ code: "conflict" });
  });

  it("refund: partial then remaining refund reopens invoice; dispute freezes", async () => {
    const { lf, invoice } = await invoiced();
    await lf.issueInvoice(sa, "tenant-a", invoice.id);
    await lf.sendInvoice(sa, "tenant-a", invoice.id);
    const { payment } = await lf.recordPayment(sa, "tenant-a", invoice.id, {
      amountPaise: 118000, provider: "bank", providerPaymentId: "pay_full",
    });
    // Run18: partial refunds persist (refundedPaise cumulative); the
    // remaining amount then completes the refund.
    const partial = await lf.refundPayment(sa, "tenant-a", payment.id, 1000, { idempotencyKey: "r17-refund-1" });
    expect(partial.status).toBe("PARTIALLY_REFUNDED");
    expect((partial as { refundedPaise?: number }).refundedPaise).toBe(1000);
    const refunded = await lf.refundPayment(sa, "tenant-a", payment.id, 117000, { idempotencyKey: "r17-refund-2" });
    expect(refunded.status).toBe("REFUNDED");
    expect((await lf.getInvoice(sa, "tenant-a", invoice.id)).status).toBe("SENT");
    const disputed = await lf.disputeInvoice(clientA, "tenant-a", invoice.id, "Amount looks wrong");
    expect(disputed.status).toBe("DISPUTED");
  });

  it("summary: ex-GST revenue, cash, cost, margin; client forbidden", async () => {
    const { lf, invoice } = await invoiced();
    await lf.issueInvoice(sa, "tenant-a", invoice.id);
    await lf.recordPayment(sa, "tenant-a", invoice.id, { amountPaise: 118000, provider: "bank" });
    await lf.recordCost(sa, "tenant-a", { category: "FREELANCER", amountPaise: 30000, incurredAt: "2026-12-05T00:00:00.000Z" });
    const s = await lf.financeSummary(amA, "tenant-a");
    expect(s).toMatchObject({
      revenueExGstPaise: 100000, gstOnIssuedPaise: 18000, cashReceivedPaise: 118000,
      outstandingPaise: 0, costPaise: 30000, marginPaise: 70000,
    });
    await expect(lf.financeSummary(clientA, "tenant-a")).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("approval persistence", () => {
  const sha = "a".repeat(64), sha2 = "b".repeat(64);
  async function created() {
    const h = harness();
    const approval = await h.content.createApproval(teamA, "tenant-a", {
      fileId: "file-1", fileVersion: 1, sha256: sha, title: "Creative",
      assignedApproverId: "am-1",
    });
    return { ...h, approval };
  }
  it("maker != approver, named approver only, version lock enforced", async () => {
    const { content, approval, fake } = await created();
    await expect(content.createApproval(teamA, "tenant-a", {
      fileId: "file-1", fileVersion: 1, sha256: sha, assignedApproverId: "team-1",
    })).rejects.toMatchObject({ reason: "SELF_APPROVAL" });
    // R40-E1: TEAM without exact-tenant APPROVALS/APPROVE grant is
    // opaque-denied before maker check (no existence/self leak).
    await expect(content.decideApproval(teamA, "tenant-a", approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    })).rejects.toMatchObject({ code: "not_found" });
    await expect(content.decideApproval(sa, "tenant-a", approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    })).rejects.toMatchObject({ reason: "NOT_ASSIGNEE" });
    await expect(content.decideApproval(amA, "tenant-a", approval.id, {
      decision: "APPROVED", expectedVersion: 2, expectedRevision: 1,
    })).rejects.toMatchObject({ reason: "STALE_VERSION" });
    const decided = await content.decideApproval(amA, "tenant-a", approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    });
    expect(decided).toMatchObject({ status: "APPROVED", decidedById: "am-1", version: 2 });
    expect(fake.rows("approvalVersion")[0]).toMatchObject({ status: "APPROVED", decidedById: "am-1" });
    expect(fake.rows("outboxEvent").some((e) => e.eventType === "APPROVAL_DECIDED")).toBe(true);
  });
  it("cross-client approval access is opaque", async () => {
    const { content, approval } = await created();
    await expect(content.getApproval(clientB, "tenant-a", approval.id))
      .rejects.toMatchObject({ code: "not_found" });
    await expect(content.decideApproval(clientB, "tenant-a", approval.id, {
      decision: "APPROVED", expectedVersion: 1, expectedRevision: 1,
    })).rejects.toMatchObject({ code: "not_found" });
    // right tenant in path, wrong tenant's approval id: WHERE tenantId denies
    await expect(content.getApproval(clientB, "tenant-b", approval.id))
      .rejects.toMatchObject({ code: "not_found" });
  });
  it("new version supersedes pending and restarts decision", async () => {
    const { content, approval, fake } = await created();
    await expect(content.submitApprovalVersion(teamA, "tenant-a", approval.id, {
      sha256: sha, fileVersion: 2, expectedRevision: 1,
    })).rejects.toMatchObject({ reason: "SAME_VERSION" });
    const resubmitted = await content.submitApprovalVersion(teamA, "tenant-a", approval.id, {
      sha256: sha2, fileVersion: 2, expectedRevision: 1,
    });
    expect(resubmitted).toMatchObject({ status: "PENDING", version: 2, fileVersion: 2 });
    expect(fake.rows("approvalVersion").map((v) => v.status)).toEqual(["SUPERSEDED", "PENDING"]);
    const decided = await content.decideApproval(amA, "tenant-a", approval.id, {
      decision: "CHANGES_REQUESTED", expectedVersion: 2, expectedRevision: 2, comment: "Fix headline",
    });
    expect(decided.status).toBe("CHANGES_REQUESTED");
  });
});

describe("report + metric persistence", () => {
  async function draft() {
    const h = harness();
    const report = await h.content.createReport(amA, "tenant-a", {
      title: "December report", periodStart: "2026-12-01T00:00:00.000Z",
      periodEnd: "2026-12-31T00:00:00.000Z", source: "Meta Graph API",
      lastSyncAt: "2026-12-09T00:00:00.000Z",
    });
    return { ...h, report };
  }
  it("publish gate: labels, substance, maker != approver, client published-only", async () => {
    const { content, report } = await draft();
    await expect(content.createReport(admin, "tenant-a", {
      title: "x", periodStart: "2026-12-01T00:00:00.000Z", periodEnd: "2026-12-31T00:00:00.000Z",
      source: "s", lastSyncAt: "2026-12-09T00:00:00.000Z",
    })).rejects.toMatchObject({ code: "not_found" }); // Admin: no reports
    await expect(content.upsertReportSection(amA, "tenant-a", report.id, {
      kind: "KPI", title: "Reach", sortOrder: 1,
    })).rejects.toMatchObject({ reason: "LABELS" });
    const reach = await content.ingestMetric(sa, "tenant-a", {
      platform: "meta", metric: "reach", date: "2026-12-08T00:00:00.000Z", value: 1234,
      attributionWindow: "7d click", sourceUpdatedAt: "2026-12-09T00:00:00.000Z",
    });
    await content.upsertReportSection(amA, "tenant-a", report.id, {
      kind: "KPI", title: "Reach", sortOrder: 1, source: "Meta Graph API",
      attributionWindow: "7d click", lastSyncAt: "2026-12-09T00:00:00.000Z",
      figures: [{ metricSnapshotId: reach.row.id, displayedValue: 1234 }],
    });
    await expect(content.transitionReport(amA, "tenant-a", report.id, "IN_REVIEW"))
      .rejects.toMatchObject({ reason: "SUBSTANCE" });
    await content.setReportVerdict(amA, "tenant-a", report.id, {
      verdict: "Reach grew steadily through the month overall.",
      badNews: "One ad set underperformed and was paused early.",
    });
    await content.transitionReport(amA, "tenant-a", report.id, "IN_REVIEW");
    await expect(content.transitionReport(amA, "tenant-a", report.id, "APPROVED"))
      .rejects.toMatchObject({ reason: "SELF_APPROVAL" });
    await expect(content.getReport(clientA, "tenant-a", report.id))
      .rejects.toMatchObject({ code: "not_found" }); // not published yet
    await content.transitionReport(sa, "tenant-a", report.id, "APPROVED");
    const published = await content.transitionReport(amA, "tenant-a", report.id, "PUBLISHED");
    expect(published.status).toBe("PUBLISHED");
    expect(published.publishedAt).not.toBeNull();
    expect((await content.getReport(clientA, "tenant-a", report.id)).id).toBe(report.id);
    await expect(content.getReport(clientB, "tenant-a", report.id))
      .rejects.toMatchObject({ code: "not_found" });
    expect(await content.listReports(clientB, "tenant-b")).toEqual([]);
  });
  it("publish blocked when approvedBy missing (seeded inconsistent row)", async () => {
    const { content, fake } = harness();
    fake.seed("report", {
      id: "report-x", tenantId: "tenant-a", title: "X", status: "APPROVED",
      createdById: "am-1", approvedById: null,
      verdict: "A substantive verdict sentence for the gate.",
      badNews: "A substantive bad-news sentence for the gate.",
    });
    fake.seed("reportSection", {
      id: "sec-x", tenantId: "tenant-a", reportId: "report-x", kind: "SUMMARY", title: "Summary", sortOrder: 1,
    });
    await expect(content.transitionReport(sa, "tenant-a", "report-x", "PUBLISHED"))
      .rejects.toMatchObject({ reason: "GATE_APPROVAL" });
  });
  it("metric ingest dedupes, revision conflicts, Admin cannot read", async () => {
    const { content } = harness();
    const dto = { platform: "meta", metric: "reach", date: "2026-12-08T00:00:00.000Z", value: 1234 };
    const first = await content.ingestMetric(sa, "tenant-a", dto);
    expect(first.duplicate).toBe(false);
    expect((await content.ingestMetric(sa, "tenant-a", dto)).duplicate).toBe(true);
    await expect(content.ingestMetric(sa, "tenant-a", { ...dto, value: 1300 }))
      .rejects.toMatchObject({ reason: "METRIC_REVISION_UNSUPPORTED" });
    expect(await content.queryMetrics(amA, "tenant-a", "reach")).toHaveLength(1);
    await expect(content.queryMetrics(admin, "tenant-a")).rejects.toMatchObject({ code: "not_found" });
    await expect(content.queryMetrics(amB, "tenant-a")).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("outbox persistence", () => {
  const dto = {
    tenantId: "tenant-a", aggregateType: "Invoice", aggregateId: "inv-1",
    eventType: "INVOICE_DUE", dedupeKey: "invoice:inv-1:due:2026-12-09",
    recipientId: "client-a-user", recipientTenantId: "tenant-a",
    audience: "CLIENT", channel: "WHATSAPP",
  };
  it("enqueue dedupes, payload conflict denied, cross-tenant refused, Admin denied", async () => {
    const { content } = harness();
    const first = await content.enqueueNotification(sa, dto);
    expect(first.duplicate).toBe(false);
    expect((await content.enqueueNotification(sa, dto)).duplicate).toBe(true);
    await expect(content.enqueueNotification(sa, { ...dto, recipientId: "someone-else" }))
      .rejects.toMatchObject({ reason: "DEDUPE_CONFLICT" });
    await expect(content.enqueueNotification(sa, { ...dto, dedupeKey: "k2", recipientTenantId: "tenant-b" }))
      .rejects.toMatchObject({ reason: "TENANT_SCOPE" });
    await expect(content.enqueueNotification(admin, { ...dto, dedupeKey: "k3" }))
      .rejects.toMatchObject({ code: "forbidden" });
  });
  it("process: deliver, retry, dead-letter, suppression, SA replay", async () => {
    const { content, fake } = harness();
    await content.enqueueNotification(sa, dto);
    const ok = await content.processOutbox(() => ({ ok: true, providerRef: "wamid-1" }));
    expect(ok.delivered).toHaveLength(1);
    expect(fake.rows("outboxEvent")[0]).toMatchObject({ status: "DELIVERED", attempts: 1 });
    await expect(content.replayDeadLetter(sa, fake.rows("outboxEvent")[0].id as string, "again"))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });

    await content.enqueueNotification(sa, { ...dto, dedupeKey: "k-fail", aggregateId: "inv-2" });
    const retried = await content.processOutbox(() => ({ ok: false, error: "provider down" }));
    expect(retried.retried).toHaveLength(1);
    const failing = fake.rows("outboxEvent").find((e) => e.dedupeKey === "k-fail")!;
    expect(failing).toMatchObject({ status: "FAILED", attempts: 1, lastError: "provider down" });
    // exhaust attempts -> dead letter
    failing.attempts = 4; failing.availableAt = new Date("2026-12-08T00:00:00Z");
    const dead = await content.processOutbox(() => ({ ok: false, error: "still down" }));
    expect(dead.deadLettered).toHaveLength(1);
    const replayed = await content.replayDeadLetter(sa, failing.id as string, "provider fixed");
    expect(replayed).toMatchObject({ status: "PENDING", attempts: 0 });
    const suppressed = await content.processOutbox(
      () => ({ ok: true, providerRef: "x" }), { stillValid: () => false });
    expect(suppressed.suppressed).toHaveLength(1);
    await expect(content.listOutbox(admin)).rejects.toMatchObject({ code: "forbidden" });
  });
});

describe("f120 persistence", () => {
  it("empty inventory is UNKNOWN, gates + self-verify enforced, Admin denied", async () => {
    const { content } = harness();
    expect(await content.f120Summary(sa)).toMatchObject({ total: 0, readiness: "UNKNOWN", readyPct: null });
    await expect(content.addF120Item(admin, { surface: "WhatsApp number" }))
      .rejects.toMatchObject({ code: "forbidden" });
    const item = await content.addF120Item(sa, { surface: "WhatsApp number", ownerId: "sa-1" });
    await content.transitionF120Item(sa, item.id, "INVENTORIED");
    await content.transitionF120Item(sa, item.id, "IN_PROGRESS");
    await expect(content.transitionF120Item(sa, item.id, "VERIFIED", { evidenceNote: "Checked in console" }))
      .rejects.toMatchObject({ reason: "SELF_VERIFY" });
    const otherSa: WorkflowActor = { ...sa, id: "sa-2" };
    const verified = await content.transitionF120Item(otherSa, item.id, "VERIFIED", {
      evidenceNote: "Verified coexistence in Meta console",
    });
    expect(verified.status).toBe("VERIFIED");
    expect(verified.verifiedAt).not.toBeNull();
    expect(await content.f120Summary(sa)).toMatchObject({ total: 1, readiness: "READY", readyPct: 100 });
  });
});
