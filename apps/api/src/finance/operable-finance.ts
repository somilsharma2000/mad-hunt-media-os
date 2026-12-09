// Run16 Worker E — retainer/invoice/payment/cost workflows, LOCAL DUMMY
// in-memory only. OA5 fixes at logic level: Payment is an event (cash date !=
// issue date), revenue is ex-GST, partial/overpay/refund/dispute are real
// states, costs exist so margin is answerable. Canonical statuses (Run15);
// GST math reuses gst.ts. No provider call, no real money can move here.
import type { InvoiceStatus, PaymentStatus, RetainerStatus, Role } from "@agency-os/shared";
import { conflict, forbidden, notFoundOpaque, validation } from "../domain/errors";
import { assertPaise, buildInvoiceTaxSnapshot, computeGst, type InvoiceTaxSnapshot, type TaxPartyInput } from "./gst";
import { canViewMoney } from "./invoice";

export interface FinanceActor { id: string; role: Role; tenantId?: string | null; assignedTenantIds?: readonly string[] }
export type BillingCycle = "MONTHLY" | "QUARTERLY" | "ANNUAL" | "ONE_TIME";
export interface Retainer {
  id: string; tenantId: string; amountPaise: number; currency: "INR";
  billingCycle: BillingCycle; status: RetainerStatus;
  startDate: string; endDate?: string; nextInvoiceAt?: string; revision: number;
}
export interface InvoiceRecord {
  id: string; tenantId: string; retainerId?: string; periodKey?: string;
  number: string; basePaise: number; cgstPaise: number; sgstPaise: number;
  igstPaise: number; totalPaise: number; status: InvoiceStatus;
  issuedAt?: string; sentAt?: string; dueDate: string; paidAt?: string;
  disputeReason?: string; revision: number;
  /** Frozen at creation from derived place-of-supply (D-16), when tax
   *  inputs were supplied. Absent = legacy caller-boolean invoice. */
  taxSnapshot?: InvoiceTaxSnapshot;
  disputeResolution?: string;
}
export interface CreditNoteRecord {
  id: string; tenantId: string; invoiceId: string; number: string;
  basePaise: number; taxPaise: number; totalPaise: number;
  reason: string; status: "ISSUED"; issuedAt: string; revision: number;
}
export interface InvoiceTaxInput {
  agency: TaxPartyInput; client: TaxPartyInput;
  sacCode?: string; gstRateBps?: number;
}
export interface PaymentRecord {
  id: string; tenantId: string; invoiceId: string; provider: string;
  providerPaymentId?: string; amountPaise: number; method?: string;
  status: PaymentStatus; capturedAt?: string; refundedPaise: number; revision: number;
}
export interface CostEntry {
  id: string; tenantId: string | null; // null = agency overhead (SA-only)
  category: "STAFF_TIME" | "FREELANCER" | "AD_SPEND_PASS_THROUGH" | "TOOLING" | "PRODUCTION" | "OTHER";
  amountPaise: number; incurredAt: string; description?: string;
}
export interface FinanceSummary {
  tenantId: string | null;
  revenueExGstPaise: number; gstOnIssuedPaise: number;
  /** D-17/D-19: disputed base excluded from revenue; issued credit notes
   *  subtract from revenue/GST/outstanding — never silently included. */
  disputedBasePaise: number; creditNotesPaise: number;
  cashReceivedPaise: number; outstandingPaise: number; overduePaise: number;
  costPaise: number; marginPaise: number;
  ageing: { current: number; d1_7: number; d8_15: number; d16_30: number; d30plus: number };
  billedByIssueMonth: Record<string, number>; cashByCaptureMonth: Record<string, number>;
}
const RETAINER_FLOW: Record<RetainerStatus, readonly RetainerStatus[]> = {
  DRAFT: ["ACTIVE", "ENDED"], ACTIVE: ["PAUSED", "ENDED"], PAUSED: ["ACTIVE", "ENDED"], ENDED: [],
};
const clone = <T>(v: T): T => structuredClone(v);
const monthKey = (iso: string): string => iso.slice(0, 7);

export function advanceBillingDate(iso: string, cycle: BillingCycle): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw validation("invalid date", "DATE");
  const months = cycle === "MONTHLY" ? 1 : cycle === "QUARTERLY" ? 3 : cycle === "ANNUAL" ? 12 : 0;
  if (months === 0) return iso;
  const day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay)); // 31 Jan -> 28/29 Feb, never 3 Mar
  return d.toISOString();
}

export class FinanceStore {
  readonly kind = "LOCAL_DUMMY_IN_MEMORY" as const;
  private retainers = new Map<string, Retainer>();
  private invoices = new Map<string, InvoiceRecord>();
  private payments = new Map<string, PaymentRecord>();
  private costs = new Map<string, CostEntry>();
  private creditNotes = new Map<string, CreditNoteRecord>();
  private counter = 0; private invoiceSeq = 0; private creditNoteSeq = 0;
  constructor(private readonly now: () => Date = () => new Date()) {}

  private nextId(p: string): string { this.counter += 1; return `${p}-local-${this.counter}`; }
  private requireMoney(actor: FinanceActor, tenantId: string): void {
    if (!canViewMoney(actor.role, { tenantId, assignedTenantIds: actor.assignedTenantIds, ownTenantId: actor.tenantId }))
      throw notFoundOpaque(); // Admin/Team/unassigned: no existence leak, zero money
  }
  private requireSA(actor: FinanceActor): void {
    if (actor.role !== "SUPER_ADMIN") throw forbidden("Money writes are Super Admin only (maker-checker pending in DB wiring)");
  }

  // ---- Retainer ----
  createRetainer(actor: FinanceActor, dto: { tenantId: string; amountPaise: number; billingCycle: BillingCycle; startDate: string; endDate?: string }): Retainer {
    this.requireSA(actor); assertPaise(dto.amountPaise);
    if (dto.amountPaise === 0) throw validation("Retainer amount must be > 0 paise", "MONEY");
    const r: Retainer = {
      id: this.nextId("retainer"), tenantId: dto.tenantId, amountPaise: dto.amountPaise,
      currency: "INR", billingCycle: dto.billingCycle, status: "DRAFT",
      startDate: dto.startDate, endDate: dto.endDate, nextInvoiceAt: dto.startDate, revision: 1,
    };
    this.retainers.set(r.id, r); return clone(r);
  }
  transitionRetainer(actor: FinanceActor, id: string, to: RetainerStatus): Retainer {
    this.requireSA(actor);
    const r = this.retainers.get(id); if (!r) throw notFoundOpaque();
    if (!RETAINER_FLOW[r.status].includes(to)) throw conflict(`Retainer cannot move ${r.status} -> ${to}`, "INVALID_TRANSITION");
    r.status = to; r.revision += 1; return clone(r);
  }
  getRetainer(actor: FinanceActor, id: string): Retainer {
    const r = this.retainers.get(id); if (!r) throw notFoundOpaque();
    this.requireMoney(actor, r.tenantId); return clone(r);
  }

  // ---- Invoice ----
  /** One invoice per (retainer, periodKey): a retried generation job returns
   *  the existing draft instead of double-billing the client. */
  generateRetainerInvoice(actor: FinanceActor, retainerId: string, dto: { periodKey: string; dueDate: string; interState?: boolean; tax?: InvoiceTaxInput }): InvoiceRecord {
    this.requireSA(actor);
    const r = this.retainers.get(retainerId); if (!r) throw notFoundOpaque();
    if (r.status !== "ACTIVE") throw conflict(`Cannot invoice a ${r.status} retainer`, "RETAINER_NOT_ACTIVE");
    const existing = [...this.invoices.values()].find((i) => i.retainerId === retainerId && i.periodKey === dto.periodKey && i.status !== "VOID");
    if (existing) return clone(existing);
    const inv = this.buildInvoice(r.tenantId, r.amountPaise, dto.dueDate, dto.interState, retainerId, dto.periodKey, dto.tax);
    r.nextInvoiceAt = advanceBillingDate(r.nextInvoiceAt ?? r.startDate, r.billingCycle); r.revision += 1;
    return clone(inv);
  }
  createInvoice(actor: FinanceActor, dto: { tenantId: string; basePaise: number; dueDate: string; interState?: boolean; tax?: InvoiceTaxInput }): InvoiceRecord {
    this.requireSA(actor);
    return clone(this.buildInvoice(dto.tenantId, dto.basePaise, dto.dueDate, dto.interState, undefined, undefined, dto.tax));
  }
  private buildInvoice(tenantId: string, basePaise: number, dueDate: string, interState: boolean | undefined, retainerId?: string, periodKey?: string, tax?: InvoiceTaxInput): InvoiceRecord {
    assertPaise(basePaise);
    if (basePaise === 0) throw validation("Invoice base must be > 0 paise", "MONEY");
    // D-16: with tax inputs, inter-state is DERIVED and snapshotted; a
    // caller boolean that disagrees is a conflict, never silently used.
    const snapshot = tax ? buildInvoiceTaxSnapshot({
      agency: tax.agency, client: tax.client, sacCode: tax.sacCode,
      gstRateBps: tax.gstRateBps, now: this.now(),
      lines: [{ description: periodKey ? `Retainer ${periodKey}` : "Services", quantity: 1, unitPaise: basePaise }],
    }) : undefined;
    if (snapshot && interState !== undefined && interState !== snapshot.interState)
      throw validation("Caller interState disagrees with derived place of supply; refusing to invoice on a guessed jurisdiction", "PLACE_OF_SUPPLY_CONFLICT");
    if (!snapshot && interState === undefined)
      throw validation("Invoice needs tax derivation inputs (agency/client GSTIN or place of supply) or an explicit interState flag", "PLACE_OF_SUPPLY_REQUIRED");
    const gst = snapshot ?? computeGst(basePaise, interState as boolean);
    this.invoiceSeq += 1;
    const inv: InvoiceRecord = {
      id: this.nextId("invoice"), tenantId, retainerId, periodKey,
      number: `LOCAL-INV-${String(this.invoiceSeq).padStart(4, "0")}`, // local-only series, never a real GST serial
      basePaise, cgstPaise: gst.cgstPaise, sgstPaise: gst.sgstPaise, igstPaise: gst.igstPaise,
      totalPaise: gst.totalPaise, status: "DRAFT", dueDate, revision: 1,
      taxSnapshot: snapshot,
    };
    this.invoices.set(inv.id, inv); return inv;
  }
  private invoice(actor: FinanceActor, id: string): InvoiceRecord {
    const inv = this.invoices.get(id); if (!inv) throw notFoundOpaque();
    this.requireMoney(actor, inv.tenantId);
    if (actor.role === "CLIENT" && inv.status === "DRAFT") throw notFoundOpaque();
    return inv;
  }
  getInvoice(actor: FinanceActor, id: string): InvoiceRecord { return clone(this.invoice(actor, id)); }
  listInvoices(actor: FinanceActor, tenantId: string): InvoiceRecord[] {
    this.requireMoney(actor, tenantId);
    return clone([...this.invoices.values()].filter((i) => i.tenantId === tenantId && !(actor.role === "CLIENT" && i.status === "DRAFT")));
  }
  issueInvoice(actor: FinanceActor, id: string): InvoiceRecord {
    this.requireSA(actor); const inv = this.invoice(actor, id);
    if (inv.status !== "DRAFT") throw conflict(`Only DRAFT can be issued, invoice is ${inv.status}`, "INVALID_TRANSITION");
    inv.status = "ISSUED"; inv.issuedAt = this.now().toISOString(); inv.revision += 1; return clone(inv);
  }
  sendInvoice(actor: FinanceActor, id: string): InvoiceRecord {
    this.requireSA(actor); const inv = this.invoice(actor, id);
    if (inv.status !== "ISSUED") throw conflict(`Only ISSUED can be sent, invoice is ${inv.status}`, "INVALID_TRANSITION");
    inv.status = "SENT"; inv.sentAt = this.now().toISOString(); inv.revision += 1; return clone(inv);
  }
  voidInvoice(actor: FinanceActor, id: string, reason: string): InvoiceRecord {
    this.requireSA(actor); const inv = this.invoice(actor, id);
    if (!reason?.trim()) throw validation("Void needs a reason", "REQUIRED");
    if (this.netPaidPaise(id) > 0) throw conflict("Invoice with captured money cannot be voided; refund/credit-note instead", "VOID_AFTER_PAYMENT");
    if (inv.status === "PAID" || inv.status === "VOID") throw conflict(`Invoice is ${inv.status}`, "INVALID_TRANSITION");
    inv.status = "VOID"; inv.revision += 1; return clone(inv); // number is kept, never reused
  }
  disputeInvoice(actor: FinanceActor, id: string, reason: string): InvoiceRecord {
    const inv = this.invoice(actor, id); // SA/AM-assigned/owning client
    if (!reason?.trim()) throw validation("Dispute needs a reason", "REQUIRED");
    // PAID included (D-19): a paid-then-disputed invoice must have a
    // path (credit note / refund), not a stuck PAID row.
    if (!["SENT", "UNPAID", "PARTIALLY_PAID", "OVERDUE", "PAID"].includes(inv.status))
      throw conflict(`Only a sent or paid invoice can be disputed, invoice is ${inv.status}`, "INVALID_TRANSITION");
    inv.status = "DISPUTED"; inv.disputeReason = reason.trim(); inv.revision += 1; return clone(inv);
  }
  /** Credit notes issued against an invoice reduce its receivable. */
  private creditPaise(invoiceId: string): number {
    return [...this.creditNotes.values()]
      .filter((c) => c.invoiceId === invoiceId && c.status === "ISSUED")
      .reduce((sum, c) => sum + c.totalPaise, 0);
  }
  listCreditNotes(actor: FinanceActor, invoiceId: string): CreditNoteRecord[] {
    const inv = this.invoice(actor, invoiceId);
    return clone([...this.creditNotes.values()].filter((c) => c.invoiceId === inv.id));
  }
  /** Issue a credit note (D-19). SA only, reason required, never more
   *  than the invoice total minus prior credit notes. Tax portion is
   *  proportional to the invoice's frozen tax share. */
  issueCreditNote(actor: FinanceActor, invoiceId: string, dto: { totalPaise: number; reason: string }): CreditNoteRecord {
    this.requireSA(actor);
    const inv = this.invoice(actor, invoiceId);
    if (!dto.reason?.trim()) throw validation("Credit note needs a reason", "REQUIRED");
    assertPaise(dto.totalPaise, "totalPaise");
    if (dto.totalPaise === 0) throw validation("Credit note must be > 0 paise", "MONEY");
    if (inv.status === "DRAFT" || inv.status === "VOID")
      throw conflict(`Cannot credit a ${inv.status} invoice`, "INVALID_TRANSITION");
    if (this.creditPaise(invoiceId) + dto.totalPaise > inv.totalPaise)
      throw conflict("Credit notes exceed the invoice total", "CREDIT_EXCEEDS_INVOICE");
    const taxShare = inv.totalPaise === 0 ? 0
      : Math.round((dto.totalPaise * (inv.cgstPaise + inv.sgstPaise + inv.igstPaise)) / inv.totalPaise);
    this.creditNoteSeq += 1;
    const note: CreditNoteRecord = {
      id: this.nextId("credit-note"), tenantId: inv.tenantId, invoiceId,
      number: `LOCAL-CN-${String(this.creditNoteSeq).padStart(4, "0")}`,
      basePaise: dto.totalPaise - taxShare, taxPaise: taxShare,
      totalPaise: dto.totalPaise, reason: dto.reason.trim(),
      status: "ISSUED", issuedAt: this.now().toISOString(), revision: 1,
    };
    this.creditNotes.set(note.id, note);
    if (inv.status !== "DISPUTED") this.refreshInvoiceStatus(inv);
    return clone(note);
  }
  /** Resolve a dispute (D-19): accept optionally issues a credit note
   *  for the agreed amount; reject returns the invoice to its derived
   *  open/paid state. Either way DISPUTED is never a dead end. */
  resolveDispute(actor: FinanceActor, invoiceId: string, dto: {
    outcome: "ACCEPT" | "REJECT"; note: string; creditTotalPaise?: number;
  }): { invoice: InvoiceRecord; creditNote?: CreditNoteRecord } {
    this.requireSA(actor);
    const inv = this.invoice(actor, invoiceId);
    if (!dto.note?.trim()) throw validation("Dispute resolution needs a note", "REQUIRED");
    if (inv.status !== "DISPUTED")
      throw conflict(`Only a DISPUTED invoice can be resolved, invoice is ${inv.status}`, "INVALID_TRANSITION");
    let creditNote: CreditNoteRecord | undefined;
    if (dto.outcome === "ACCEPT" && dto.creditTotalPaise !== undefined) {
      creditNote = this.issueCreditNote(actor, invoiceId, { totalPaise: dto.creditTotalPaise, reason: dto.note });
    }
    inv.disputeResolution = `${dto.outcome}: ${dto.note.trim()}`;
    // Re-derive from money: refreshInvoiceStatus skips DISPUTED, so move
    // to a neutral open state first, then let derivation settle it.
    inv.status = inv.sentAt ? "SENT" : "ISSUED";
    this.refreshInvoiceStatus(inv);
    return { invoice: clone(inv), creditNote };
  }
  /** Dunning must freeze on DISPUTED/PAID/VOID/DRAFT (send-time re-check, A7). */
  dunningAllowed(invoiceId: string): boolean {
    const inv = this.invoices.get(invoiceId);
    return !!inv && ["SENT", "UNPAID", "PARTIALLY_PAID", "OVERDUE"].includes(inv.status);
  }

  // ---- Payment ----
  private netPaidPaise(invoiceId: string): number {
    return [...this.payments.values()]
      .filter((p) => p.invoiceId === invoiceId && (p.status === "CAPTURED" || p.status === "PARTIALLY_REFUNDED" || p.status === "REFUNDED"))
      .reduce((sum, p) => sum + p.amountPaise - p.refundedPaise, 0);
  }
  balancePaise(actor: FinanceActor, invoiceId: string): number {
    const inv = this.invoice(actor, invoiceId);
    return Math.max(0, inv.totalPaise - this.netPaidPaise(invoiceId) - this.creditPaise(invoiceId));
  }
  /** Record a payment event. Duplicate providerPaymentId with same amount is
   *  an idempotent replay; same id with a different amount is a conflict —
   *  never a silent second credit (OA5-06). FAILED never touches balance. */
  recordPayment(actor: FinanceActor, invoiceId: string, dto: {
    amountPaise: number; provider: string; providerPaymentId?: string; method?: string;
    status?: Extract<PaymentStatus, "CAPTURED" | "FAILED" | "INITIATED">; capturedAt?: string;
  }): { payment: PaymentRecord; invoice: InvoiceRecord; unallocatedPaise: number } {
    this.requireSA(actor);
    const inv = this.invoice(actor, invoiceId);
    assertPaise(dto.amountPaise);
    if (dto.amountPaise === 0) throw validation("Payment must be > 0 paise", "MONEY");
    if (dto.providerPaymentId) {
      const dup = [...this.payments.values()].find((p) => p.providerPaymentId === dto.providerPaymentId);
      if (dup) {
        if (dup.invoiceId !== invoiceId || dup.amountPaise !== dto.amountPaise)
          throw conflict("providerPaymentId already recorded with different invoice/amount", "PAYMENT_ID_CONFLICT");
        return { payment: clone(dup), invoice: clone(inv), unallocatedPaise: Math.max(0, this.netPaidPaise(invoiceId) - inv.totalPaise) };
      }
    }
    if (inv.status === "DRAFT" || inv.status === "VOID")
      throw conflict(`Cannot record payment on a ${inv.status} invoice`, "INVALID_TRANSITION");
    const status = dto.status ?? "CAPTURED";
    const payment: PaymentRecord = {
      id: this.nextId("payment"), tenantId: inv.tenantId, invoiceId, provider: dto.provider,
      providerPaymentId: dto.providerPaymentId, amountPaise: dto.amountPaise, method: dto.method,
      status, capturedAt: status === "CAPTURED" ? (dto.capturedAt ?? this.now().toISOString()) : undefined,
      refundedPaise: 0, revision: 1,
    };
    this.payments.set(payment.id, payment);
    this.refreshInvoiceStatus(inv);
    return { payment: clone(payment), invoice: clone(inv), unallocatedPaise: Math.max(0, this.netPaidPaise(invoiceId) - inv.totalPaise) };
  }
  refundPayment(actor: FinanceActor, paymentId: string, amountPaise: number): PaymentRecord {
    this.requireSA(actor); assertPaise(amountPaise);
    const p = this.payments.get(paymentId); if (!p) throw notFoundOpaque();
    if (p.status !== "CAPTURED" && p.status !== "PARTIALLY_REFUNDED")
      throw conflict(`Only captured money can be refunded, payment is ${p.status}`, "INVALID_TRANSITION");
    if (amountPaise === 0 || p.refundedPaise + amountPaise > p.amountPaise)
      throw validation("Refund exceeds captured amount", "MONEY");
    p.refundedPaise += amountPaise;
    p.status = p.refundedPaise === p.amountPaise ? "REFUNDED" : "PARTIALLY_REFUNDED";
    p.revision += 1;
    const inv = this.invoices.get(p.invoiceId); if (inv) this.refreshInvoiceStatus(inv);
    return clone(p);
  }
  private refreshInvoiceStatus(inv: InvoiceRecord): void {
    if (inv.status === "DRAFT" || inv.status === "VOID" || inv.status === "DISPUTED") return;
    const paid = this.netPaidPaise(inv.id);
    const balance = inv.totalPaise - paid - this.creditPaise(inv.id);
    if (balance <= 0) { inv.status = "PAID"; inv.paidAt = inv.paidAt ?? this.now().toISOString(); }
    else if (this.now().getTime() > new Date(inv.dueDate).getTime()) inv.status = "OVERDUE";
    else if (paid > 0) inv.status = "PARTIALLY_PAID";
    else inv.status = inv.sentAt ? (inv.status === "UNPAID" ? "UNPAID" : "SENT") : "ISSUED";
    if (balance > 0) inv.paidAt = undefined;
    inv.revision += 1;
  }
  /** Nightly-style derivation with the one server clock (F-347). */
  refreshOverdue(actor: FinanceActor): string[] {
    this.requireSA(actor);
    const changed: string[] = [];
    for (const inv of this.invoices.values()) {
      const before = inv.status; this.refreshInvoiceStatus(inv);
      if (inv.status !== before) changed.push(inv.id);
    }
    return changed;
  }

  // ---- Cost / margin / summary ----
  recordCost(actor: FinanceActor, dto: { tenantId: string | null; category: CostEntry["category"]; amountPaise: number; incurredAt: string; description?: string }): CostEntry {
    this.requireSA(actor); assertPaise(dto.amountPaise);
    const cost: CostEntry = { id: this.nextId("cost"), ...dto };
    this.costs.set(cost.id, cost); return clone(cost);
  }
  summary(actor: FinanceActor, tenantId: string): FinanceSummary {
    this.requireMoney(actor, tenantId);
    if (actor.role === "CLIENT") throw forbidden("Agency margin/cost summary is not a client view");
    const now = this.now().getTime();
    const invoices = [...this.invoices.values()].filter((i) => i.tenantId === tenantId && i.status !== "DRAFT" && i.status !== "VOID");
    const ageing = { current: 0, d1_7: 0, d8_15: 0, d16_30: 0, d30plus: 0 };
    const billedByIssueMonth: Record<string, number> = {};
    const cashByCaptureMonth: Record<string, number> = {};
    let outstanding = 0, overdue = 0;
    for (const inv of invoices) {
      if (inv.issuedAt) billedByIssueMonth[monthKey(inv.issuedAt)] = (billedByIssueMonth[monthKey(inv.issuedAt)] ?? 0) + inv.totalPaise;
      const balance = Math.max(0, inv.totalPaise - this.netPaidPaise(inv.id) - this.creditPaise(inv.id));
      outstanding += balance;
      if (balance > 0) {
        const days = Math.floor((now - new Date(inv.dueDate).getTime()) / 86_400_000);
        if (days <= 0) ageing.current += balance;
        else if (days <= 7) ageing.d1_7 += balance;
        else if (days <= 15) ageing.d8_15 += balance;
        else if (days <= 30) ageing.d16_30 += balance;
        else ageing.d30plus += balance;
        if (days > 0) overdue += balance;
      }
    }
    let cash = 0;
    for (const p of this.payments.values()) {
      if (p.tenantId !== tenantId || !p.capturedAt) continue;
      const net = p.amountPaise - p.refundedPaise;
      cash += net;
      cashByCaptureMonth[monthKey(p.capturedAt)] = (cashByCaptureMonth[monthKey(p.capturedAt)] ?? 0) + net;
    }
    const creditNotes = [...this.creditNotes.values()].filter((c) => c.tenantId === tenantId && c.status === "ISSUED");
    const creditBase = creditNotes.reduce((s, c) => s + c.basePaise, 0);
    const creditTax = creditNotes.reduce((s, c) => s + c.taxPaise, 0);
    const disputedBase = invoices.filter((i) => i.status === "DISPUTED").reduce((s, i) => s + i.basePaise, 0);
    const revenueExGst = invoices.filter((i) => i.status !== "DISPUTED").reduce((s, i) => s + i.basePaise, 0) - creditBase;
    const cost = [...this.costs.values()].filter((c) => c.tenantId === tenantId).reduce((s, c) => s + c.amountPaise, 0);
    return {
      tenantId, revenueExGstPaise: revenueExGst,
      gstOnIssuedPaise: invoices.filter((i) => i.status !== "DISPUTED").reduce((s, i) => s + i.cgstPaise + i.sgstPaise + i.igstPaise, 0) - creditTax,
      disputedBasePaise: disputedBase,
      creditNotesPaise: creditNotes.reduce((s, c) => s + c.totalPaise, 0),
      cashReceivedPaise: cash, outstandingPaise: outstanding, overduePaise: overdue,
      costPaise: cost, marginPaise: revenueExGst - cost,
      ageing, billedByIssueMonth, cashByCaptureMonth,
    };
  }
}
