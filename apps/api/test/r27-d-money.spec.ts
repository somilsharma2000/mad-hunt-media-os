// R27-D money: GST snapshot in DB invoice path (C-01) + PDF/delivery/
// payment-link honest slots (C-03). Fake DB port captures exactly what
// would be persisted; no real DB, provider, payment or delivery.
import {
  DbInvoiceService, readTaxSnapshot, type InvoiceDbPort, type MoneyActor,
} from "../src/finance/db-invoice.service";
import {
  requestInvoiceDelivery, requestInvoicePdf, requestPaymentLink,
} from "../src/finance/invoice-slots";

const SA: MoneyActor = { id: "sa-1", role: "SUPER_ADMIN", tenantId: null, accessibleTenantIds: null };
const AM: MoneyActor = { id: "am-1", role: "ACCOUNT_MANAGER", tenantId: null, accessibleTenantIds: ["t-1"], assignedTenantIds: ["t-1"] };
const AM_OTHER: MoneyActor = { ...AM, id: "am-2", accessibleTenantIds: ["t-9"], assignedTenantIds: ["t-9"] };
const ADMIN: MoneyActor = { id: "ad-1", role: "ADMIN", tenantId: null, accessibleTenantIds: null };
const TEAM: MoneyActor = { id: "tm-1", role: "TEAM", tenantId: null, accessibleTenantIds: ["t-1"] };
const CLIENT_BILLING: MoneyActor = { id: "c-1", role: "CLIENT", tenantId: "t-1", accessibleTenantIds: ["t-1"], contactType: "BILLING" };
const CLIENT_OWNER: MoneyActor = { ...CLIENT_BILLING, id: "c-2", contactType: "OWNER" };
const CLIENT_STAFF: MoneyActor = { ...CLIENT_BILLING, id: "c-3", contactType: "STAFF" };
const CLIENT_OTHER: MoneyActor = { ...CLIENT_BILLING, id: "c-4", tenantId: "t-9", accessibleTenantIds: ["t-9"] };

const profile = (over: Record<string, unknown>) => ({
  id: "p", ownerType: "CLIENT", agencyId: null, tenantId: "t-1", legalName: null,
  gstin: null, placeOfSupply: null, sacCode: "998314", gstRateBps: 1800,
  isDefault: true, version: 1, createdAt: new Date(), updatedAt: new Date(), ...over,
});

function fakeDb(opts: { agency?: unknown[]; client?: unknown[]; tenant?: Record<string, unknown> } = {}) {
  const invoices = new Map<string, Record<string, unknown>>();
  const retainers = new Map<string, Record<string, unknown>>([["r-1", {
    id: "r-1", tenantId: "t-1", amountPaise: 5_000_000, currency: "INR",
    billingCycle: "MONTHLY", status: "ACTIVE", startDate: new Date("2026-12-01T00:00:00Z"),
    endDate: null, nextInvoiceAt: new Date("2026-12-01T00:00:00Z"), contractId: null,
    version: 1, createdAt: new Date(), updatedAt: new Date(),
  }]]);
  const audit: { action: string; detail?: Record<string, unknown> }[] = [];
  let seq = 0; let idSeq = 0;
  const tenant = {
    id: "t-1", legalName: "Client Legal", brandName: "Client", gstin: null,
    placeOfSupply: null, ...(opts.tenant ?? {}),
  };
  const db: InvoiceDbPort = {
    runner: { scoped: async (_t, fn) => fn({} as never) },
    findTenant: async (_tx, id) => (id === "t-1" ? tenant : null) as never,
    listTaxProfiles: async () => (opts.client ?? [profile({ gstin: "27ABCDE1234F1Z5" })]) as never,
    listAgencyTaxProfiles: async () => (opts.agency ?? [profile({
      id: "pa", ownerType: "AGENCY", tenantId: null, gstin: "08ABCDE1234F1Z5",
    })]) as never,
    findInvoice: async (_tx, tenantId, id) => {
      const inv = invoices.get(id);
      return (inv && inv.tenantId === tenantId ? inv : null) as never;
    },
    findInvoiceByIdempotencyKey: async (_tx, tenantId, key) =>
      ([...invoices.values()].find((i) => i.tenantId === tenantId && i.idempotencyKey === key) ?? null) as never,
    createInvoice: async (_tx, data) => {
      idSeq += 1;
      const inv = {
        id: `inv-${idSeq}`, version: 1, issuedAt: null, sentAt: null, paidAt: null,
        razorpayPaymentId: null, webhookIdempotencyKey: null, irn: null,
        series: null, financialYear: null, sequenceValue: null,
        createdAt: new Date(), updatedAt: new Date(), ...(data as object),
      };
      invoices.set(inv.id, inv);
      return inv as never;
    },
    updateInvoice: async (_tx, tenantId, id, version, data) => {
      const inv = invoices.get(id);
      if (!inv || inv.tenantId !== tenantId || inv.version !== version) return false;
      Object.assign(inv, data, { version: version + 1 });
      return true;
    },
    allocateInvoiceSequence: async () => ({ value: ++seq, mode: "delegate" as const }),
    findRetainer: async (_tx, tenantId, id) => {
      const r = retainers.get(id);
      return (r && r.tenantId === tenantId ? r : null) as never;
    },
    updateRetainer: async (_tx, tenantId, id, version, data) => {
      const r = retainers.get(id);
      if (!r || r.tenantId !== tenantId || r.version !== version) return false;
      Object.assign(r, data, { version: version + 1 });
      return true;
    },
    appendAudit: async (_tx, _actor, action, o) => { audit.push({ action, detail: o.detail }); },
  };
  return { db, invoices, retainers, audit, seq: () => seq };
}
const svc = (f: ReturnType<typeof fakeDb>) =>
  new DbInvoiceService(f.db, () => new Date("2026-12-09T10:00:00Z"));
const DUE = "2026-12-24T00:00:00Z";

describe("C-01 GST snapshot in DB invoice path", () => {
  it("Rajasthan agency x Maharashtra client => IGST + frozen snapshot persisted", async () => {
    const f = fakeDb();
    const inv = await svc(f).createInvoice(SA, "t-1", { basePaise: 10_000_000, dueDate: DUE });
    expect(inv.number).toMatch(/^INV\/26-27\/0001$/);
    expect(inv.cgstPaise).toBe(0); expect(inv.sgstPaise).toBe(0);
    expect(inv.igstPaise).toBe(1_800_000); expect(inv.totalPaise).toBe(11_800_000);
    expect(inv.placeOfSupply).toBe("Maharashtra"); expect(inv.sacCode).toBe("998314");
    const snap = readTaxSnapshot(inv as never)!;
    expect(snap.interState).toBe(true);
    expect(snap.agencyStateCode).toBe("08"); expect(snap.clientStateCode).toBe("27");
    expect(snap.gstRateBps).toBe(1800); expect(snap.lines).toHaveLength(1);
    expect((inv.lineItems as { kind: string }).kind).toBe("GST_TAX_SNAPSHOT_V1");
    expect(f.audit[0]).toMatchObject({ action: "invoice.create", detail: { interState: true, placeOfSupply: "Maharashtra" } });
  });

  it("intra-state Rajasthan x Rajasthan => CGST+SGST, no IGST; lines+discount honoured", async () => {
    const f = fakeDb({ client: [profile({ gstin: "08ABCDE1234F1Z5" })] });
    const inv = await svc(f).createInvoice(SA, "t-1", {
      lines: [{ description: "Retainer", quantity: 2, unitPaise: 3_000_000, discountPaise: 1_000_000 }],
      dueDate: DUE,
    });
    expect(inv.baseAmountPaise).toBe(5_000_000);
    expect(inv.cgstPaise).toBe(450_000); expect(inv.sgstPaise).toBe(450_000);
    expect(inv.igstPaise).toBe(0); expect(inv.totalPaise).toBe(5_900_000);
    expect(readTaxSnapshot(inv as never)!.discountPaise).toBe(1_000_000);
  });

  it("rejects caller interState / number / tax totals (C-01 root cause)", async () => {
    const s = svc(fakeDb());
    await expect(s.createInvoice(SA, "t-1", { basePaise: 100, dueDate: DUE, interState: true }))
      .rejects.toMatchObject({ reason: "CALLER_TAX_FIELD" });
    await expect(s.createInvoice(SA, "t-1", { basePaise: 100, dueDate: DUE, number: "INV/1" }))
      .rejects.toMatchObject({ reason: "CALLER_TAX_FIELD" });
    await expect(s.createInvoice(SA, "t-1", { basePaise: 100, dueDate: DUE, totalPaise: 118 }))
      .rejects.toMatchObject({ reason: "CALLER_TAX_FIELD" });
  });

  it("conflicting GSTIN vs place-of-supply refused; missing agency profile = setup-pending 503", async () => {
    const conflicted = svc(fakeDb({ client: [profile({ gstin: "27ABCDE1234F1Z5", placeOfSupply: "Rajasthan" })] }));
    await expect(conflicted.createInvoice(SA, "t-1", { basePaise: 100_000, dueDate: DUE }))
      .rejects.toMatchObject({ reason: "PLACE_OF_SUPPLY" });
    const noAgency = svc(fakeDb({ agency: [] }));
    await expect(noAgency.createInvoice(SA, "t-1", { basePaise: 100_000, dueDate: DUE }))
      .rejects.toMatchObject({ httpStatus: 503, reason: "AGENCY_TAX_PROFILE_MISSING" });
    const ambiguous = svc(fakeDb({ client: [
      profile({ id: "a", isDefault: false, gstin: "27ABCDE1234F1Z5" }),
      profile({ id: "b", isDefault: false, gstin: "08ABCDE1234F1Z5" }),
    ] }));
    await expect(ambiguous.createInvoice(SA, "t-1", { basePaise: 100_000, dueDate: DUE }))
      .rejects.toMatchObject({ reason: "TAX_PROFILE_AMBIGUOUS" });
  });

  it("rate is data: client TaxProfile gstRateBps drives the split", async () => {
    const f = fakeDb({ client: [profile({ gstin: "27ABCDE1234F1Z5", gstRateBps: 500 })] });
    const inv = await svc(f).createInvoice(SA, "t-1", { basePaise: 10_000_000, dueDate: DUE });
    expect(inv.igstPaise).toBe(500_000);
    expect(readTaxSnapshot(inv as never)!.gstRateBps).toBe(500);
  });

  it("issue freezes: TaxProfile edit after create does not change issued invoice", async () => {
    const client = [profile({ gstin: "27ABCDE1234F1Z5" })];
    const f = fakeDb({ client });
    const s = svc(f);
    const inv = await s.createInvoice(SA, "t-1", { basePaise: 10_000_000, dueDate: DUE });
    // Profile edited after create: different state + rate.
    (client[0] as Record<string, unknown>).gstin = "08ABCDE1234F1Z5";
    (client[0] as Record<string, unknown>).gstRateBps = 500;
    const issued = await s.issueInvoice(SA, "t-1", inv.id);
    expect(issued.status).toBe("ISSUED"); expect(issued.issuedAt).not.toBeNull();
    expect(issued.igstPaise).toBe(1_800_000); expect(issued.cgstPaise).toBe(0);
    expect(issued.placeOfSupply).toBe("Maharashtra");
    expect(f.audit.at(-1)).toMatchObject({ action: "invoice.issued", detail: { snapshotFrozenAtCreate: true } });
  });

  it("legacy snapshot-less DRAFT derives + persists snapshot at issue", async () => {
    const f = fakeDb();
    f.invoices.set("legacy-1", {
      id: "legacy-1", tenantId: "t-1", number: "INV/26-27/0099", status: "DRAFT",
      baseAmountPaise: 10_000_000, cgstPaise: 900_000, sgstPaise: 900_000, igstPaise: 0,
      totalPaise: 11_800_000, dueDate: new Date(DUE), lineItems: null,
      placeOfSupply: null, sacCode: null, version: 1, issuedAt: null,
    });
    const issued = await svc(f).issueInvoice(SA, "t-1", "legacy-1");
    // Derived truth (inter-state IGST) replaces the legacy wrong split.
    expect(issued.igstPaise).toBe(1_800_000); expect(issued.cgstPaise).toBe(0);
    expect(readTaxSnapshot(issued as never)!.interState).toBe(true);
    expect(f.audit.at(-1)).toMatchObject({ detail: { snapshotFrozenAtCreate: false } });
  });

  it("tampered snapshot (drift vs columns) blocks issue and read", async () => {
    const f = fakeDb(); const s = svc(f);
    const inv = await s.createInvoice(SA, "t-1", { basePaise: 10_000_000, dueDate: DUE });
    (f.invoices.get(inv.id) as Record<string, unknown>).totalPaise = 1;
    await expect(s.issueInvoice(SA, "t-1", inv.id)).rejects.toMatchObject({ reason: "TAX_SNAPSHOT_DRIFT" });
    await expect(s.getInvoice(SA, "t-1", inv.id)).rejects.toMatchObject({ reason: "TAX_SNAPSHOT_DRIFT" });
  });

  it("idempotent create replay consumes no second number; retainer period replay same", async () => {
    const f = fakeDb(); const s = svc(f);
    const a = await s.createInvoice(SA, "t-1", { basePaise: 100_000, dueDate: DUE, idempotencyKey: "k-1" });
    const b = await s.createInvoice(SA, "t-1", { basePaise: 100_000, dueDate: DUE, idempotencyKey: "k-1" });
    expect(b.id).toBe(a.id); expect(f.seq()).toBe(1);
    await expect(s.createInvoice(SA, "t-1", { basePaise: 200_000, dueDate: DUE, idempotencyKey: "k-1" }))
      .rejects.toMatchObject({ reason: "IDEMPOTENCY_CONFLICT" });
    const r1 = await s.generateRetainerInvoice(SA, "t-1", "r-1", { periodKey: "2026-12", dueDate: DUE });
    const r2 = await s.generateRetainerInvoice(SA, "t-1", "r-1", { periodKey: "2026-12", dueDate: DUE });
    expect(r2.id).toBe(r1.id);
    expect(readTaxSnapshot(r1 as never)).not.toBeNull();
    expect((f.retainers.get("r-1")!.nextInvoiceAt as Date).toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("money law: SA + assigned AM + client OWNER/BILLING only", () => {
  it("writes SA-only; reads opaque-denied for Admin/Team/unassigned AM/client STAFF/other client", async () => {
    const f = fakeDb(); const s = svc(f);
    const inv = await s.createInvoice(SA, "t-1", { basePaise: 100_000, dueDate: DUE });
    await s.issueInvoice(SA, "t-1", inv.id);
    for (const actor of [AM, ADMIN, TEAM, CLIENT_BILLING])
      await expect(s.createInvoice(actor, "t-1", { basePaise: 1, dueDate: DUE }))
        .rejects.toMatchObject({ httpStatus: 403 });
    for (const actor of [SA, AM, CLIENT_BILLING, CLIENT_OWNER])
      await expect(s.getInvoice(actor, "t-1", inv.id)).resolves.toMatchObject({ id: inv.id });
    for (const actor of [ADMIN, TEAM, AM_OTHER, CLIENT_STAFF, CLIENT_OTHER])
      await expect(s.getInvoice(actor, "t-1", inv.id)).rejects.toMatchObject({ httpStatus: 404 });
  });
});

describe("C-03 slots: honest NOT_CONNECTED, never fake sent/paid/PDF", () => {
  async function issuedInvoice() {
    const f = fakeDb(); const s = svc(f);
    const inv = await s.createInvoice(SA, "t-1", { basePaise: 10_000_000, dueDate: DUE });
    return { f, s, inv: await s.issueInvoice(SA, "t-1", inv.id) };
  }

  it("PDF slot: NOT_CONNECTED, no bytes, setup list; draft refused; money law enforced", async () => {
    const { inv } = await issuedInvoice();
    const pdf = await requestInvoicePdf(CLIENT_BILLING, inv as never);
    expect(pdf).toMatchObject({ status: "NOT_CONNECTED", executed: false, bytes: null });
    if (pdf.status === "NOT_CONNECTED") expect(pdf.setupNeeded.length).toBeGreaterThan(0);
    await expect(requestInvoicePdf(ADMIN, inv as never)).rejects.toMatchObject({ httpStatus: 404 });
    await expect(requestInvoicePdf(SA, { ...inv, status: "DRAFT" } as never))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
  });

  it("delivery slot: SETUP_PENDING_NOT_SENT, sentAt null, invoice status untouched", async () => {
    const { f, inv } = await issuedInvoice();
    const email = await requestInvoiceDelivery(AM, inv as never, { channel: "EMAIL", recipient: "billing@client.example" });
    expect(email).toMatchObject({ status: "SETUP_PENDING_NOT_SENT", executed: false, sentAt: null });
    const wa = await requestInvoiceDelivery(SA, inv as never, { channel: "WHATSAPP", recipient: "+91 98765 43210" });
    expect(wa.status).toBe("SETUP_PENDING_NOT_SENT");
    expect(f.invoices.get(inv.id)!.status).toBe("ISSUED"); // never flipped to SENT
    expect(f.invoices.get(inv.id)!.sentAt).toBeNull();
    await expect(requestInvoiceDelivery(SA, inv as never, { channel: "EMAIL", recipient: "nope" }))
      .rejects.toMatchObject({ reason: "RECIPIENT" });
    await expect(requestInvoiceDelivery(CLIENT_STAFF, inv as never, { channel: "EMAIL", recipient: "a@b.example" }))
      .rejects.toMatchObject({ httpStatus: 404 });
  });

  it("payment-link slot: Razorpay NOT_CONNECTED, url null, exact balance; paid/void refused", async () => {
    const { inv } = await issuedInvoice();
    const link = await requestPaymentLink(CLIENT_OWNER, inv as never, { paidPaise: 1_800_000 });
    expect(link).toMatchObject({
      status: "NOT_CONNECTED", executed: false, provider: "RAZORPAY",
      url: null, amountPaise: 10_000_000, currency: "INR",
    });
    await expect(requestPaymentLink(SA, { ...inv, status: "PAID" } as never))
      .rejects.toMatchObject({ reason: "INVALID_TRANSITION" });
    await expect(requestPaymentLink(SA, inv as never, { paidPaise: inv.totalPaise }))
      .rejects.toMatchObject({ reason: "NO_BALANCE" });
    await expect(requestPaymentLink(TEAM, inv as never)).rejects.toMatchObject({ httpStatus: 404 });
  });

  it("snapshot-less legacy invoice cannot enter any slot", async () => {
    const { inv } = await issuedInvoice();
    const legacy = { ...inv, lineItems: null };
    await expect(requestInvoicePdf(SA, legacy as never)).rejects.toMatchObject({ reason: "TAX_SNAPSHOT_MISSING" });
    await expect(requestPaymentLink(SA, legacy as never)).rejects.toMatchObject({ reason: "TAX_SNAPSHOT_MISSING" });
  });
});
