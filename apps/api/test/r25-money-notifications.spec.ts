// R25-C Money+Notifications — D-04/D-16..D-19/D-24/D-25 local proof.
// Fake delegates / in-memory only: NO real DB, Razorpay, email or
// WhatsApp claim. Provider delivery remains setup-pending.
import { createHmac } from "node:crypto";
import {
  buildInvoiceTaxSnapshot, computeGst, computeGstAtRate, derivePlaceOfSupply,
} from "../src/finance/gst";
import { FinanceStore } from "../src/finance/operable-finance";
import { RazorpayWebhookController } from "../src/finance/razorpay.controller";
import { buildNotificationDrafts } from "../src/notifications/notification-engine";
import { NotificationsService, paginateAll } from "../src/notifications/notifications.service";
import {
  resolveClientRecipients, resolveStaffRecipients,
} from "../src/notifications/recipients";
import { prisma } from "../src/tenancy/tenant.prisma";
import { tenantContextStorage, type TenantContext } from "../src/tenancy/tenant-context";

const SA = { id: "sa-1", role: "SUPER_ADMIN" as const };
const CLIENT_A = { id: "c-a", role: "CLIENT" as const, tenantId: "client-a" };
const now = () => new Date("2026-12-09T10:00:00+05:30");

function install(fakes: Record<string, unknown>): void {
  const p = prisma as unknown as Record<string, unknown>;
  for (const key of Object.keys(p)) delete p[key];
  p.$transaction = async (fn: (tx: unknown) => unknown) => fn(prisma);
  p.$executeRawUnsafe = async () => undefined;
  Object.assign(p, fakes);
}

describe("D-16 GST derivation + snapshot", () => {
  it("derives inter/intra-state from GSTIN/state, refuses conflicts and unknowns", () => {
    expect(derivePlaceOfSupply(
      { gstin: "08ABCDE1234F1Z5" }, { placeOfSupply: "Maharashtra (27)" },
    )).toMatchObject({ agencyStateCode: "08", clientStateCode: "27", interState: true, placeOfSupply: "Maharashtra" });
    expect(derivePlaceOfSupply({ placeOfSupply: "Rajasthan" }, { gstin: "08ABCDE1234F1Z5" }).interState).toBe(false);
    expect(() => derivePlaceOfSupply({ gstin: "08ABCDE1234F1Z5", placeOfSupply: "Delhi" }, { placeOfSupply: "Delhi" }))
      .toThrow(/Conflicting agency/);
    expect(() => derivePlaceOfSupply({}, { placeOfSupply: "Delhi" })).toThrow(/Missing agency/);
    expect(() => derivePlaceOfSupply({ placeOfSupply: "Atlantis" }, { placeOfSupply: "Delhi" }))
      .toThrow(/Unknown agency/);
  });

  it("rate is data (bps); seed 18% arithmetic preserved", () => {
    expect(computeGst(4012700, false)).toEqual({
      basePaise: 4012700, cgstPaise: 361100, sgstPaise: 361100, igstPaise: 0, totalPaise: 4734900,
    });
    expect(computeGstAtRate(100000, true, 500).igstPaise).toBe(5000);
    expect(() => computeGstAtRate(100000, true, 10001)).toThrow(/gstRateBps/);
  });

  it("snapshot freezes derivation, SAC, rate and lines", () => {
    const snap = buildInvoiceTaxSnapshot({
      agency: { placeOfSupply: "08" }, client: { placeOfSupply: "27" },
      sacCode: "998361", gstRateBps: 1800, now: now(),
      lines: [{ description: "Retainer", quantity: 2, unitPaise: 50000, discountPaise: 10000 }],
    });
    expect(snap).toMatchObject({
      basePaise: 90000, igstPaise: 16200, totalPaise: 106200,
      interState: true, sacCode: "998361", placeOfSupply: "Maharashtra",
    });
    expect(Object.isFrozen(snap)).toBe(true);
    expect(Object.isFrozen(snap.lines)).toBe(true);
  });

  it("FinanceStore: derived snapshot stored; caller boolean conflict refused", () => {
    const s = new FinanceStore(now);
    const inv = s.createInvoice(SA, {
      tenantId: "client-a", basePaise: 100000, dueDate: "2026-12-20",
      tax: { agency: { placeOfSupply: "08" }, client: { placeOfSupply: "08" }, sacCode: "998361" },
    });
    expect(inv.taxSnapshot).toMatchObject({ interState: false, placeOfSupply: "Rajasthan" });
    expect(inv.cgstPaise + inv.sgstPaise).toBe(18000);
    expect(() => s.createInvoice(SA, {
      tenantId: "client-a", basePaise: 100000, dueDate: "2026-12-20", interState: true,
      tax: { agency: { placeOfSupply: "08" }, client: { placeOfSupply: "08" } },
    })).toThrow(/PLACE_OF_SUPPLY|disagrees/);
  });
});

describe("D-19 credit-note / dispute path + D-17 summary truth", () => {
  function sentInvoice(s: FinanceStore) {
    const inv = s.createInvoice(SA, {
      tenantId: "client-a", basePaise: 100000, dueDate: "2026-12-20", interState: false,
    });
    s.issueInvoice(SA, inv.id);
    return s.sendInvoice(SA, inv.id);
  }

  it("dispute -> accept with credit note settles receivable; summary excludes disputed, subtracts credit", () => {
    const s = new FinanceStore(now);
    const inv = sentInvoice(s);
    s.disputeInvoice(CLIENT_A, inv.id, "Wrong amount");
    expect(s.summary(SA, "client-a")).toMatchObject({
      revenueExGstPaise: 0, disputedBasePaise: 100000,
    });
    const resolved = s.resolveDispute(SA, inv.id, {
      outcome: "ACCEPT", note: "Agreed full credit", creditTotalPaise: inv.totalPaise,
    });
    expect(resolved.creditNote).toMatchObject({ totalPaise: 118000, status: "ISSUED" });
    expect(s.balancePaise(SA, inv.id)).toBe(0);
    expect(s.listCreditNotes(SA, inv.id)).toHaveLength(1);
    expect(s.summary(SA, "client-a")).toMatchObject({
      revenueExGstPaise: 0, creditNotesPaise: 118000, outstandingPaise: 0,
    });
  });

  it("dispute reject returns to open; paid invoice can be disputed and credited; over-credit refused", () => {
    const s = new FinanceStore(now);
    const inv = sentInvoice(s);
    s.disputeInvoice(CLIENT_A, inv.id, "Check");
    expect(s.resolveDispute(SA, inv.id, { outcome: "REJECT", note: "Correct as billed" }).invoice.status).toBe("SENT");
    s.recordPayment(SA, inv.id, { amountPaise: inv.totalPaise, provider: "manual" });
    expect(s.getInvoice(SA, inv.id).status).toBe("PAID");
    s.disputeInvoice(CLIENT_A, inv.id, "Paid but service not delivered");
    const resolved = s.resolveDispute(SA, inv.id, {
      outcome: "ACCEPT", note: "Partial credit", creditTotalPaise: 59000,
    });
    expect(resolved.creditNote?.totalPaise).toBe(59000);
    expect(() => s.issueCreditNote(SA, inv.id, { totalPaise: 999999, reason: "too much" }))
      .toThrow(/exceed/);
  });
});

describe("D-04 Razorpay webhook: SENT invoice, audit row, mismatch un-acked", () => {
  const secret = "test-webhook-secret";
  const body = (amount: number) => Buffer.from(JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { id: "pay_sent_1", status: "captured", amount, currency: "INR", notes: { invoiceId: "inv-sent" } } } },
  }));
  const sign = (b: Buffer) => createHmac("sha256", secret).update(b).digest("hex");

  it("SENT settles with Payment+WebhookEvent+Outbox+Audit rows; replay duplicate; wrong amount 422", async () => {
    process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    process.env.SYSTEM_AUDIT_ACTOR_ID = "system-actor-1";
    const invoice: Record<string, unknown> = {
      id: "inv-sent", tenantId: "tenant-a", totalPaise: 118000, status: "SENT",
      version: 2, razorpayPaymentId: null, webhookIdempotencyKey: null,
    };
    const payments: Record<string, unknown>[] = [];
    const webhookEvents: Record<string, unknown>[] = [];
    const outbox: Record<string, unknown>[] = [];
    const audit: Record<string, unknown>[] = [];
    const sink = (rows: Record<string, unknown>[]) => ({
      createMany: async (a: { data: Record<string, unknown>[] }) => { rows.push(...a.data); return { count: a.data.length }; },
    });
    install({
      invoice: {
        findUnique: async () => invoice,
        updateMany: async (a: { data: Record<string, unknown> }) => {
          Object.assign(invoice, a.data, { version: (invoice.version as number) + 1 });
          return { count: 1 };
        },
      },
      payment: {
        findMany: async () => payments,
        findFirst: async (a: { where: { providerPaymentId: string } }) =>
          payments.find((x) => x.providerPaymentId === a.where.providerPaymentId) ?? null,
        ...sink(payments),
      },
      webhookEvent: sink(webhookEvents),
      outboxEvent: sink(outbox),
      auditLog: sink(audit),
    });
    const ctl = new RazorpayWebhookController();
    const wrong = body(100);
    await expect(ctl.receive({ rawBody: wrong }, sign(wrong)))
      .rejects.toMatchObject({ status: 422 });
    expect(payments).toHaveLength(0);

    const right = body(118000);
    await expect(ctl.receive({ rawBody: right }, sign(right))).resolves.toEqual({ outcome: "processed" });
    expect(invoice.status).toBe("PAID");
    expect(payments).toHaveLength(1);
    expect(webhookEvents).toHaveLength(1);
    expect(outbox).toHaveLength(1);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: "system-actor-1", action: "payment.captured", tenantId: "tenant-a" });
    expect((audit[0].detail as Record<string, unknown>).source).toBe("razorpay_webhook");

    await expect(ctl.receive({ rawBody: right }, sign(right))).resolves.toEqual({ outcome: "duplicate" });
    expect(payments).toHaveLength(1);
    expect(audit).toHaveLength(1);
    delete process.env.RAZORPAY_WEBHOOK_SECRET;
    delete process.env.SYSTEM_AUDIT_ACTOR_ID;
  });
});

describe("D-24 recipient resolution + engine quiet hours / narrow audience", () => {
  const users = [
    { id: "sa", role: "SUPER_ADMIN", tenantId: null },
    { id: "am-a", role: "ACCOUNT_MANAGER", tenantId: null, clientAssignments: [{ tenantId: "tenant-a", kind: "ACCOUNT_MANAGER" }] },
    { id: "team-b", role: "TEAM", tenantId: null, clientAssignments: [{ tenantId: "tenant-b", kind: "TEAM" }] },
    { id: "bill-a", role: "CLIENT", tenantId: "tenant-a", contactType: "BILLING" },
    { id: "staff-a", role: "CLIENT", tenantId: "tenant-a", contactType: "STAFF" },
    { id: "gone-a", role: "CLIENT", tenantId: "tenant-a", contactType: "OWNER", isActive: false },
    { id: "bill-b", role: "CLIENT", tenantId: "tenant-b", contactType: "BILLING" },
  ];
  it("billing picks typed active own-tenant users; staff picks SA + assigned AM only", () => {
    expect(resolveClientRecipients(users, "tenant-a", { billing: true })).toEqual(["bill-a"]);
    expect(resolveStaffRecipients(users, "tenant-a", { accountManagersOnly: true })).toEqual(["sa", "am-a"]);
    expect(resolveStaffRecipients(users, null)).toEqual(["sa"]);
  });

  it("SENT invoice drafts to client; outbound deferred in quiet hours; inactive + non-AM approval audience excluded", () => {
    const night = new Date("2026-12-09T23:30:00+05:30"); // Wed 23:30 IST
    const drafts = buildNotificationDrafts({
      now: night, tasks: [], waitingTickets: [], connections: [], contracts: [],
      approvals: [{
        id: "ap1", tenantId: "tenant-a", fileId: "f1", status: "PENDING",
        createdAt: new Date(night.getTime() - 72 * 3600_000), notifiedUserIds: ["am-a"],
      }],
      invoices: [{
        id: "inv1", tenantId: "tenant-a", number: "INV-1", status: "SENT",
        dueDate: new Date(night.getTime() + 86400_000), clientUserIds: ["bill-a"],
      }],
      recipients: [
        { userId: "bill-a", tenantScope: ["tenant-a"], role: "CLIENT", prefs: [] },
        { userId: "am-a", tenantScope: ["tenant-a"], role: "ACCOUNT_MANAGER", prefs: [] },
        { userId: "team-a", tenantScope: ["tenant-a"], role: "TEAM", prefs: [] },
        { userId: "gone-a", tenantScope: ["tenant-a"], role: "CLIENT", prefs: [], active: false },
      ],
    });
    const invoiceDrafts = drafts.filter((d) => d.category === "INVOICE_DUE");
    expect(invoiceDrafts.map((d) => d.userId)).toEqual(["bill-a", "bill-a", "bill-a"]);
    expect(invoiceDrafts.find((d) => d.channel === "IN_APP")?.scheduledFor).toEqual(night);
    expect(invoiceDrafts.find((d) => d.channel === "EMAIL")?.scheduledFor.toISOString())
      .toBe(new Date("2026-12-10T09:00:00+05:30").toISOString());
    expect(drafts.filter((d) => d.category === "APPROVAL_WAITING").every((d) => d.userId === "am-a")).toBe(true);
    expect(drafts.some((d) => d.userId === "gone-a" || d.userId === "team-a")).toBe(false);
  });
});

describe("D-24/D-25 inbox + outbox processor + no silent caps", () => {
  it("paginateAll walks every page", async () => {
    const all = Array.from({ length: 7 }, (_, i) => ({ id: `id-${i}` }));
    const rows = await paginateAll(async (cursor, take) => {
      const start = cursor ? all.findIndex((r) => r.id === cursor) + 1 : 0;
      return all.slice(start, start + take);
    }, 3);
    expect(rows).toHaveLength(7);
  });

  it("inbox is actor-self, cursor-paginated with hasMore; markRead/unread scoped", async () => {
    const rows = [{ id: "n3" }, { id: "n2" }, { id: "n1" }];
    let whereSeen: Record<string, unknown> = {};
    install({
      notification: {
        findMany: async (q: { where: Record<string, unknown>; take: number }) => {
          whereSeen = q.where; return rows.slice(0, q.take);
        },
        updateMany: async () => ({ count: 1 }),
        count: async () => 2,
      },
    });
    const svc = new NotificationsService();
    const ctx: TenantContext = {
      userId: "u-1", keycloakId: "k", role: "TEAM", tenantId: null,
      accessibleTenantIds: ["tenant-a"], isActive: true, grants: [],
    } as TenantContext;
    const page = await tenantContextStorage.run(ctx, () => svc.listInbox({ limit: 2 }));
    expect(page.rows).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).toBe("n2");
    expect(whereSeen).toMatchObject({ userId: "u-1", channel: "IN_APP", status: "SENT" });
    await expect(tenantContextStorage.run(ctx, () => svc.markInboxRead("n3"))).resolves.toEqual({ updated: 1 });
    await expect(tenantContextStorage.run(ctx, () => svc.unreadCount())).resolves.toBe(2);
  });

  it("outbox PAYMENT_CAPTURED -> inbox SENT + outbound PENDING setup-pending; unknown type retries, never faked", async () => {
    const events: Record<string, unknown>[] = [
      {
        id: "ev1", tenantId: "tenant-a", aggregateType: "Invoice", aggregateId: "inv1",
        eventType: "PAYMENT_CAPTURED", payload: { amountPaise: 118000 }, attempts: 0, status: "PENDING",
      },
      {
        id: "ev2", tenantId: "tenant-a", aggregateType: "Tenant", aggregateId: "tenant-a",
        eventType: "CLIENT_STATUS_CHANGED", payload: {}, attempts: 0, status: "PENDING",
      },
    ];
    const notifications: Record<string, unknown>[] = [];
    install({
      outboxEvent: {
        updateMany: async (a: { where: { id?: string; status?: unknown }; data: Record<string, unknown> }) => {
          const ev = events.find((e) => e.id === a.where.id);
          if (ev) {
            const { attempts, ...rest } = a.data as { attempts?: { increment: number } };
            Object.assign(ev, rest);
            if (attempts) ev.attempts = (ev.attempts as number) + attempts.increment;
          }
          return { count: ev ? 1 : 0 };
        },
        findMany: async () => events,
      },
      user: {
        findMany: async () => [
          { id: "sa", role: "SUPER_ADMIN", tenantId: null, notificationPreferences: [], clientAssignments: [] },
          { id: "bill-a", role: "CLIENT", tenantId: "tenant-a", contactType: "BILLING", notificationPreferences: [], clientAssignments: [] },
        ],
      },
      notification: {
        createMany: async (a: { data: Record<string, unknown>[] }) => {
          notifications.push(...a.data); return { count: a.data.length };
        },
      },
    });
    const svc = new NotificationsService();
    const result = await svc.processOutboxDue(now());
    expect(result).toMatchObject({ processed: 1, retried: 1 });
    expect(events[0].status).toBe("DELIVERED");
    expect(events[1].status).toBe("FAILED");
    expect(String(events[1].lastError)).toMatch(/No notification mapping/);
    const inApp = notifications.filter((n) => n.channel === "IN_APP");
    expect(inApp.map((n) => n.userId).sort()).toEqual(["bill-a", "sa"]);
    expect(inApp.every((n) => n.status === "SENT")).toBe(true);
    const outbound = notifications.filter((n) => n.channel !== "IN_APP");
    expect(outbound.every((n) => n.status === "PENDING"
      && String(n.failureReason).startsWith("SETUP_PENDING"))).toBe(true);
  });
});
